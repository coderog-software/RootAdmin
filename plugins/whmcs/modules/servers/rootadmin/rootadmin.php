<?php
/**
 * RootAdmin provisioning module for WHMCS (M17 part 4).
 *
 * Install: copy this folder to <whmcs>/modules/servers/rootadmin. Add a server
 * of type "RootAdmin" with the panel's hostname and an admin API token (scopes
 * customers:write and customers:read) in the Password field. Each WHMCS
 * service becomes a RootAdmin customer (or reseller) with the billing
 * reference "whmcs:<service id>".
 *
 * No dependencies beyond PHP's curl and json extensions. TLS certificates are
 * always verified when "Secure" is on.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

if (!defined('WHMCS')) {
    die('This file cannot be accessed directly');
}

/** Seconds the panel may hold a request while the operation runs. */
const ROOTADMIN_WAIT_SECONDS = 25;

/** RootAdmin's minimum password length. */
const ROOTADMIN_MIN_PASSWORD = 12;

function rootadmin_MetaData()
{
    return [
        'DisplayName' => 'RootAdmin',
        'APIVersion' => '1.1',
        'RequiresServer' => true,
        'DefaultSSLPort' => '443',
        'DefaultNonSSLPort' => '80',
        'ServiceSingleSignOnLabel' => 'Open control panel',
    ];
}

function rootadmin_ConfigOptions()
{
    return [
        'Package' => [
            'Type' => 'text',
            'Size' => '40',
            'Description' => 'Name of a RootAdmin package, e.g. Starter',
        ],
        'Account type' => [
            'Type' => 'dropdown',
            'Options' => 'customer,reseller',
            'Default' => 'customer',
            'Description' => 'A reseller gets the package as the pool for all its customers',
        ],
    ];
}

/* ------------------------------------------------------------------ HTTP */

class RootAdminError extends Exception
{
}

/** The panel's base URL from the WHMCS server settings. */
function rootadmin_base(array $params)
{
    $host = trim((string) ($params['serverhostname'] ?: $params['serverip']));
    if ($host === '' || !preg_match('/^[A-Za-z0-9.\-\[\]:]+$/', $host)) {
        throw new RootAdminError('Set the RootAdmin hostname on the server');
    }
    $secure = !empty($params['serversecure']);
    $port = (int) ($params['serverport'] ?? 0);
    $default = $secure ? 443 : 80;
    return ($secure ? 'https' : 'http') . '://' . $host . ($port && $port !== $default ? ':' . $port : '');
}

function rootadmin_token(array $params)
{
    $token = trim((string) ($params['serverpassword'] ?? ''));
    if ($token === '') {
        throw new RootAdminError('Put a RootAdmin API token in the server Password field');
    }
    return $token;
}

/**
 * One API call. Returns the decoded JSON body; throws RootAdminError with the
 * panel's message on any error.
 */
function rootadmin_call(array $params, $method, $path, ?array $body = null)
{
    $url = rootadmin_base($params) . $path;
    $ch = curl_init($url);
    $headers = [
        'Authorization: Bearer ' . rootadmin_token($params),
        'Accept: application/json',
        'User-Agent: RootAdmin-WHMCS/1.0',
    ];
    if ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    }
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => ROOTADMIN_WAIT_SECONDS + 15,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS | CURLPROTO_HTTP,
    ]);
    $raw = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $error = curl_error($ch);
    curl_close($ch);

    // Never log the token; WHMCS masks the values listed last. A sign-in link
    // is a credential too, so its response is not logged.
    $logged = strpos($path, '/billing/login-links') !== false ? '[sign-in link not logged]' : $raw;
    logModuleCall('rootadmin', $method . ' ' . $path, $body, $logged, null, [
        rootadmin_token($params),
        (string) ($body['input']['password'] ?? ''),
    ]);

    if ($raw === false) {
        throw new RootAdminError('Could not reach RootAdmin: ' . $error);
    }
    $data = json_decode($raw, true);
    if ($status >= 400 || !is_array($data)) {
        $message = is_array($data)
            ? ($data['error'] ?? ($data['errors'][0]['message'] ?? null))
            : null;
        throw new RootAdminError($message ?: 'RootAdmin answered HTTP ' . $status);
    }
    return $data;
}

/** Requests an operation and waits for it. Returns its result. */
function rootadmin_operation(array $params, $name, array $input)
{
    $data = rootadmin_call(
        $params,
        'POST',
        '/api/v1/operations?wait=' . ROOTADMIN_WAIT_SECONDS,
        ['name' => $name, 'input' => $input]
    );
    $op = $data['data'] ?? [];
    switch ($op['status'] ?? '') {
        case 'succeeded':
            return $op['result'] ?? [];
        case 'failed':
        case 'cancelled':
        case 'rejected':
            throw new RootAdminError($op['error'] ?: 'The operation failed in RootAdmin');
        case 'awaiting_approval':
            throw new RootAdminError('Waiting for approval in RootAdmin (operation ' . $op['id'] . ')');
        default:
            throw new RootAdminError('Still running in RootAdmin (operation ' . ($op['id'] ?? '?') . '); check it there');
    }
}

/** The service's billing reference in RootAdmin. */
function rootadmin_ref(array $params)
{
    return 'whmcs:' . (int) $params['serviceid'];
}

function rootadmin_account(array $params, $withPassword)
{
    $client = $params['clientsdetails'] ?? [];
    $name = trim((string) ($client['companyname'] ?? ''));
    if ($name === '') {
        $name = trim(($client['firstname'] ?? '') . ' ' . ($client['lastname'] ?? ''));
    }
    $package = trim((string) ($params['configoption1'] ?? ''));
    if ($package === '') {
        throw new RootAdminError('Set the RootAdmin package on the product (Module Settings)');
    }
    $input = [
        'ref' => rootadmin_ref($params),
        'kind' => ($params['configoption2'] ?? '') === 'reseller' ? 'reseller' : 'customer',
        'package' => $package,
        'name' => $name !== '' ? $name : 'Client ' . (int) $params['userid'],
        'email' => (string) ($client['email'] ?? ''),
    ];
    $password = (string) ($params['password'] ?? '');
    if ($withPassword && strlen($password) >= ROOTADMIN_MIN_PASSWORD) {
        $input['password'] = $password;
    }
    return $input;
}

/** Runs $fn and turns errors into the message WHMCS shows. */
function rootadmin_try(callable $fn)
{
    try {
        $fn();
        return 'success';
    } catch (Exception $e) {
        return $e->getMessage();
    }
}

/* ------------------------------------------------------------- functions */

function rootadmin_TestConnection(array $params)
{
    try {
        $me = rootadmin_call($params, 'GET', '/api/v1/me');
        $scopes = $me['scopes'] ?? [];
        $missing = array_diff(['customers:write', 'customers:read'], $scopes);
        if (!in_array($me['role'] ?? '', ['admin', 'owner'], true)) {
            return ['success' => false, 'error' => 'The token must belong to an admin'];
        }
        if ($missing && !in_array('*', $scopes, true)) {
            return ['success' => false, 'error' => 'The token needs the scopes ' . implode(', ', $missing)];
        }
        return ['success' => true, 'error' => ''];
    } catch (Exception $e) {
        return ['success' => false, 'error' => $e->getMessage()];
    }
}

function rootadmin_CreateAccount(array $params)
{
    return rootadmin_try(function () use ($params) {
        $input = rootadmin_account($params, true);
        rootadmin_operation($params, 'billing.account.set', $input);
        // The client signs in with their email.
        if (isset($params['model']) && $input['email'] !== '') {
            $params['model']->serviceProperties->save(['Username' => $input['email']]);
        }
    });
}

function rootadmin_SuspendAccount(array $params)
{
    return rootadmin_try(function () use ($params) {
        $reason = trim((string) ($params['suspendreason'] ?? ''));
        rootadmin_operation($params, 'billing.account.suspend', [
            'ref' => rootadmin_ref($params),
            'reason' => $reason !== '' ? substr($reason, 0, 200) : 'Suspended in billing',
        ]);
    });
}

function rootadmin_UnsuspendAccount(array $params)
{
    return rootadmin_try(function () use ($params) {
        rootadmin_operation($params, 'billing.account.unsuspend', ['ref' => rootadmin_ref($params)]);
    });
}

/** Sites stop and people are turned off; RootAdmin keeps the data for staff to delete. */
function rootadmin_TerminateAccount(array $params)
{
    return rootadmin_try(function () use ($params) {
        rootadmin_operation($params, 'billing.account.terminate', ['ref' => rootadmin_ref($params)]);
    });
}

function rootadmin_ChangePackage(array $params)
{
    return rootadmin_try(function () use ($params) {
        rootadmin_operation($params, 'billing.account.set', rootadmin_account($params, false));
    });
}

function rootadmin_ChangePassword(array $params)
{
    return rootadmin_try(function () use ($params) {
        $password = (string) ($params['password'] ?? '');
        if (strlen($password) < ROOTADMIN_MIN_PASSWORD) {
            throw new RootAdminError('Use a password of at least ' . ROOTADMIN_MIN_PASSWORD . ' characters');
        }
        rootadmin_operation($params, 'billing.account.password', [
            'ref' => rootadmin_ref($params),
            'password' => $password,
        ]);
    });
}

/** "Open control panel": a link that signs the client in once, within 60 seconds. */
function rootadmin_ServiceSingleSignOn(array $params)
{
    try {
        $data = rootadmin_call($params, 'POST', '/api/v1/billing/login-links', [
            'ref' => rootadmin_ref($params),
        ]);
        $url = (string) ($data['data']['url'] ?? '');
        if (strpos($url, 'https://') !== 0 && strpos($url, 'http://') !== 0) {
            throw new RootAdminError('RootAdmin did not return a sign-in link');
        }
        return ['success' => true, 'redirectTo' => $url];
    } catch (Exception $e) {
        return ['success' => false, 'errorMsg' => $e->getMessage()];
    }
}

function rootadmin_ClientArea(array $params)
{
    try {
        $account = rootadmin_operation($params, 'billing.account.get', ['ref' => rootadmin_ref($params)]);
        return [
            'templatefile' => 'templates/clientarea',
            'vars' => [
                'rootadmin' => [
                    'status' => (string) ($account['status'] ?? ''),
                    'package' => (string) ($account['package'] ?? ''),
                    'usage' => (array) ($account['usage'] ?? []),
                    'overLimits' => (array) ($account['overLimits'] ?? []),
                ],
            ],
        ];
    } catch (Exception $e) {
        return [
            'templatefile' => 'templates/clientarea',
            'vars' => ['rootadmin' => ['error' => 'The control panel could not be reached.']],
        ];
    }
}

function rootadmin_AdminServicesTabFields(array $params)
{
    try {
        $a = rootadmin_operation($params, 'billing.account.get', ['ref' => rootadmin_ref($params)]);
        $usage = [];
        foreach ((array) ($a['usage'] ?? []) as $k => $v) {
            $usage[] = htmlspecialchars($k . ': ' . $v, ENT_QUOTES);
        }
        return [
            'RootAdmin' => htmlspecialchars(ucfirst((string) $a['kind']) . ', ' . $a['status'] . ', package ' . ($a['package'] ?? 'none'), ENT_QUOTES),
            'Signs in as' => htmlspecialchars((string) ($a['person'] ?? ''), ENT_QUOTES),
            'Usage' => implode('<br>', $usage),
        ];
    } catch (Exception $e) {
        return ['RootAdmin' => htmlspecialchars($e->getMessage(), ENT_QUOTES)];
    }
}
