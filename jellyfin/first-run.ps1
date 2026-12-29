# Does what Jellyfin's setup wizard does, over its API: the login, the Movies and
# Shows libraries, and converting video on the graphics card. The wizard is only
# marked finished at the very end, so it's safe to run again if it stops halfway.

param(
    [Parameter(Mandatory)] [string] $Url,
    [Parameter(Mandatory)] [string] $Media,
    [Parameter(Mandatory)] [pscredential] $Login,
    [switch] $Nvenc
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
    # Jellyfin answers 503 until it has finished starting, which takes a while the
    # first time.
    foreach ($i in 1..60) {
        try { return Invoke-RestMethod @ask }
        catch { if ($i -eq 60 -or [int]$_.Exception.Response.StatusCode -ne 503) { throw } }
        Start-Sleep 2
    }
}

$name = $Login.UserName
$password = $Login.GetNetworkCredential().Password

Call Post '/Startup/Configuration' @{ ServerName = $env:COMPUTERNAME; UICulture = 'en-US'; MetadataCountryCode = 'US'; PreferredMetadataLanguage = 'en' } | Out-Null
# Reading the first user is what makes Jellyfin create it.
Call Get '/Startup/User' | Out-Null
# It answers 403 when an earlier try already set the login, and then signing in
# below needs that same password.
try { Call Post '/Startup/User' @{ Name = $name; Password = $password } | Out-Null }
catch { if ([int]$_.Exception.Response.StatusCode -ne 403) { throw } }
# "Remote" is anything outside the home network.
Call Post '/Startup/RemoteAccess' @{ EnableRemoteAccess = $false } | Out-Null

$session = Call Post '/Users/AuthenticateByName' @{ Username = $name; Pw = $password }
$script:auth = "$client, Token=`"$($session.AccessToken)`""

$have = @(Call Get '/Library/VirtualFolders' | ForEach-Object { $_.Name })
foreach ($library in @(@('Movies', 'movies'), @('Shows', 'tvshows'))) {
    if ($have -contains $library[0]) { continue }
    $options = @{ EnableRealtimeMonitor = $true; PathInfos = @(@{ Path = Join-Path $Media $library[0] }) }
    Call Post "/Library/VirtualFolders?name=$($library[0])&collectionType=$($library[1])&refreshLibrary=false" @{ LibraryOptions = $options } | Out-Null
}

$encoding = Call Get '/System/Configuration/encoding'
$encoding.EnableThrottling = $true
$encoding.EnableSegmentDeletion = $true
if ($Nvenc) {
    $encoding.HardwareAccelerationType = 'nvenc'
    $encoding.EnableHardwareEncoding = $true
    $encoding.EnableTonemapping = $true
    $encoding.HardwareDecodingCodecs = @('h264', 'hevc', 'mpeg2video', 'vc1', 'vp8', 'vp9', 'av1')
}
Call Post '/System/Configuration/encoding' $encoding | Out-Null

Call Post '/Startup/Complete' | Out-Null
Call Post '/Library/Refresh' | Out-Null
Call Post '/Sessions/Logout' | Out-Null
