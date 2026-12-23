{* RootAdmin service details (M17 part 4). Values are escaped. *}
{if $rootadmin.error}
  <div class="alert alert-warning">{$rootadmin.error|escape}</div>
{else}
  <div class="row">
    <div class="col-sm-5 text-right"><strong>Status</strong></div>
    <div class="col-sm-7">{$rootadmin.status|escape|ucfirst}</div>
  </div>
  <div class="row">
    <div class="col-sm-5 text-right"><strong>Package</strong></div>
    <div class="col-sm-7">{$rootadmin.package|escape}</div>
  </div>
  {foreach $rootadmin.usage as $name => $value}
    <div class="row">
      <div class="col-sm-5 text-right"><strong>{$name|escape}</strong></div>
      <div class="col-sm-7">{$value|escape}</div>
    </div>
  {/foreach}
  {foreach $rootadmin.overLimits as $line}
    <div class="alert alert-warning">{$line|escape}</div>
  {/foreach}
  <p class="text-center">
    <a href="clientarea.php?action=productdetails&amp;id={$serviceid|escape:'url'}&amp;dosinglesignon=1" class="btn btn-primary" target="_blank" rel="noopener">Open control panel</a>
  </p>
{/if}
