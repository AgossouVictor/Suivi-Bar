$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Url = "http://127.0.0.1:3847"

function Test-ServerReady {
    try {
        $resp = Invoke-WebRequest -Uri "$Url/api/state" -UseBasicParsing -TimeoutSec 2
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

if (-not (Test-ServerReady)) {
    Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $AppDir -WindowStyle Hidden
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 300
        if (Test-ServerReady) { break }
    }
}

$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$edge64 = "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"

if (Test-Path $edge) {
    Start-Process $edge -ArgumentList "--app=$Url", "--window-size=1360,860"
} elseif (Test-Path $edge64) {
    Start-Process $edge64 -ArgumentList "--app=$Url", "--window-size=1360,860"
} elseif (Test-Path $chrome) {
    Start-Process $chrome -ArgumentList "--app=$Url", "--window-size=1360,860"
} else {
    Start-Process $Url
}
