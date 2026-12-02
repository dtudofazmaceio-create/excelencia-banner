<?php
/*
 * Excelência Studio · ponte para baixar o catálogo (página, PDF e fotos).
 * O navegador da revendedora pede o arquivo a este servidor, que busca no site do catálogo.
 * Só aceita endereços dos domínios abaixo (e fotos de qualquer servidor, apenas se forem imagens).
 */
$PERMITIDOS = ['excelencialingerie.com.br'];   // inclua outros domínios do catálogo, se houver
$LIMITE = 60 * 1024 * 1024;                     // 60 MB

header('Access-Control-Allow-Origin: *');
$url = isset($_GET['url']) ? trim($_GET['url']) : '';
if (!preg_match('#^https?://#i', $url)) { http_response_code(400); exit('url invalida'); }

function host_ok($u, $lista) {
  $h = strtolower((string)parse_url($u, PHP_URL_HOST));
  foreach ($lista as $d) { if ($h === $d || substr($h, -strlen('.' . $d)) === '.' . $d) return true; }
  return false;
}
$ip = gethostbyname((string)parse_url($url, PHP_URL_HOST));
if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) { http_response_code(403); exit('negado'); }

$ch = curl_init($url);
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 5,
  CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_TIMEOUT => 90, CURLOPT_ENCODING => '',
  CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
  CURLOPT_USERAGENT => 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36 ExcelenciaStudio',
  CURLOPT_NOPROGRESS => false,
  CURLOPT_PROGRESSFUNCTION => function ($c, $dt, $d) use ($LIMITE) { return ($dt > $LIMITE || $d > $LIMITE) ? 1 : 0; },
]);
$body = curl_exec($ch);
$code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
$final = (string)curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
curl_close($ch);

if ($body === false) { http_response_code(502); exit('falha ao baixar'); }
$doCatalogo = host_ok($url, $PERMITIDOS) && host_ok($final, $PERMITIDOS);
$ehImagem = stripos($type, 'image/') === 0;
if (!$doCatalogo && !$ehImagem) { http_response_code(403); exit('negado'); }

http_response_code($code ?: 200);
header('Content-Type: ' . ($type ?: 'application/octet-stream'));
header('Cache-Control: public, max-age=900');
echo $body;
