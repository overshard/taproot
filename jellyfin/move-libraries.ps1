# Points Jellyfin's Movies and Shows at $Media, over its API. The new folder goes
# in before the old one comes out, and it's safe to run again if it stops halfway.

param(
    [Parameter(Mandatory)] [string] $Url,
    [Parameter(Mandatory)] [string] $Media
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$client = 'MediaBrowser Client="taproot", Device="setup", DeviceId="taproot-setup", Version="1"'
$script:auth = $client

function Call($method, $path, $body) {
    $ask = @{ Method = $method; Uri = "$Url$path"; Headers = @{ Authorization = $script:auth }; TimeoutSec = 60 }
    if ($null -ne $body) {
        $ask.ContentType = 'application/json; charset=utf-8'
        $ask.Body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $body -Depth 20 -Compress))
    }
    Invoke-RestMethod @ask
}

Write-Host "`nSign in to Jellyfin with the login the TVs use, so its libraries can move to $Media`n"
$session = $null
while (-not $session) {
    $name = Read-Host 'Username'
    $login = New-Object pscredential $name, (Read-Host 'Password' -AsSecureString)
    try { $session = Call Post '/Users/AuthenticateByName' @{ Username = $name; Pw = $login.GetNetworkCredential().Password } }
    catch { Write-Host "That didn't work, try again. $_" }
}
$script:auth = "$client, Token=`"$($session.AccessToken)`""

try {
    foreach ($library in 'Movies', 'Shows') {
        $new = Join-Path $Media $library
        $paths = { @((Call Get '/Library/VirtualFolders') | ForEach-Object { $_ } | Where-Object Name -eq $library | ForEach-Object { $_.Locations }) }
        if ((& $paths) -notcontains $new) {
            Call Post '/Library/VirtualFolders/Paths?refreshLibrary=false' @{ Name = $library; Path = $new; PathInfo = @{ Path = $new } } | Out-Null
        }
        if ((& $paths) -notcontains $new) { throw "$library didn't take $new, so its old folder stays" }
        foreach ($old in (& $paths | Where-Object { $_ -ne $new })) {
            $query = "name=$library&path=$([uri]::EscapeDataString($old))&refreshLibrary=false"
            Call Delete "/Library/VirtualFolders/Paths?$query" | Out-Null
        }
    }
    Call Post '/Library/Refresh' | Out-Null
} finally { try { Call Post '/Sessions/Logout' | Out-Null } catch { } }
