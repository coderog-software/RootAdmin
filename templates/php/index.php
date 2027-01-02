<?php
// A single PHP page served by FrankenPHP. Health check: /?health
if (isset($_GET['health'])) {
    header('Content-Type: text/plain');
    echo 'ok';
    return;
}
$version = htmlspecialchars(PHP_VERSION, ENT_QUOTES);
?><!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Hello from PHP</title></head>
  <body>
    <h1>Hello from PHP <?= $version ?> on RootAdmin</h1>
  </body>
</html>
