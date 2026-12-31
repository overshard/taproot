# The Windows side of setup.sh, which copies it over and runs it. Fixing and
# removing need an administrator, checking doesn't.

param(
    [ValidateSet('fix', 'check', 'remove')] [string] $Mode = 'check',
    [string] $Owner = "$env:USERDOMAIN\$env:USERNAME"
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$url = 'http://127.0.0.1:8096'
# The external drive, with the folders at the top of it.
$media = 'E:\'
$folders = 'Movies', 'Shows', 'Audiobooks', 'Incoming'
$rule = 'Jellyfin-Home'
$service = 'JellyfinServer'
$program = Join-Path $env:ProgramFiles 'Jellyfin\Server'
$log = Join-Path $PSScriptRoot 'result.txt'
$script:drift = $false

function Say($text) { Write-Host $text; if ($Mode -ne 'check') { Add-Content $log $text } }

function Info { try { Invoke-RestMethod "$url/System/Info/Public" -TimeoutSec 5 } catch { $null } }

function Wait-Jellyfin {
    foreach ($i in 1..60) { $info = Info; if ($info.Version) { return $info }; Start-Sleep 1 }
    throw "Jellyfin didn't answer on $url"
}

function Step($name, [scriptblock] $test, [scriptblock] $fix) {
    $good = try { [bool](& $test) } catch { $false }
    if ($good) { if ($Mode -eq 'fix') { Say "ok      $name" }; return }
    if ($Mode -eq 'check') { Say "drift   should be: $name"; $script:drift = $true; return }
    Say "fixing  $name"
    & $fix | Out-Null
    if (-not (& $test)) { throw "still not true: $name" }
}

# Whether the account the service runs as can use the graphics card. A service has
# no desktop, so this can fail when it works for a normal user.
function Test-Nvenc {
    $out = Join-Path $env:ProgramData 'jellyfin-nvenc-test'
    New-Item -ItemType Directory $out -Force | Out-Null
    icacls $out /grant '*S-1-5-20:(OI)(CI)M' | Out-Null
    $arguments = "-v error -y -f lavfi -i testsrc2=s=1280x720:r=24 -t 2 -c:v h264_nvenc `"$out\test.mkv`""
    try {
        $action = New-ScheduledTaskAction -Execute "$program\ffmpeg.exe" -Argument $arguments
        $who = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\NETWORK SERVICE' -LogonType ServiceAccount
        Register-ScheduledTask jellyfin-nvenc-test -Action $action -Principal $who -Force | Out-Null
        Start-ScheduledTask jellyfin-nvenc-test
        foreach ($i in 1..20) { Start-Sleep 1; if ((Get-ScheduledTask jellyfin-nvenc-test).State -ne 'Running') { break } }
        $done = (Get-ScheduledTaskInfo jellyfin-nvenc-test).LastTaskResult -eq 0
        $done -and (Get-Item "$out\test.mkv" -ErrorAction SilentlyContinue).Length -gt 0
    } catch { $false } finally {
        Unregister-ScheduledTask jellyfin-nvenc-test -Confirm:$false -ErrorAction SilentlyContinue
        Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Ask-Login {
    Write-Host "`nChoose the login for Jellyfin. You'll type it once on each TV.`n"
    $name = Read-Host 'Username (Enter for isaac)'
    if (-not $name) { $name = 'isaac' }
    while ($true) {
        $first = Read-Host 'Password' -AsSecureString
        $again = Read-Host 'Same password again' -AsSecureString
        $one = New-Object pscredential $name, $first
        $two = New-Object pscredential $name, $again
        if ($first.Length -and $one.GetNetworkCredential().Password -ceq $two.GetNetworkCredential().Password) { return $one }
        Write-Host "Those were empty or didn't match, try again."
    }
}

function Remove-Everything {
    Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    if (Test-Path "$program\Uninstall.exe") {
        # With _?= it runs in place, so this waits for it to finish.
        Start-Process "$program\Uninstall.exe" -ArgumentList "/S _?=$program" -Wait
        if (Get-Service $service -ErrorAction SilentlyContinue) { throw 'the service is still there' }
        Remove-Item $program -Recurse -Force
    }
    Say "Removed. The media on $media and Jellyfin's own data in $env:ProgramData\Jellyfin are still there."
}

function Setup {
    # Asked first so the rest can run on its own.
    $login = $null
    if ($Mode -eq 'fix' -and -not (Info).StartupWizardCompleted) { $login = Ask-Login }

    Step "$media has its folders, and Jellyfin can only read it" {
        $acl = Get-Acl $media
        $service = $acl.Access | Where-Object { $_.IdentityReference -eq 'NT AUTHORITY\NETWORK SERVICE' }
        $wide = $acl.Access | Where-Object { $_.IdentityReference -match 'Authenticated Users$|^BUILTIN\\Users$|^Everyone$' }
        -not ($folders | Where-Object { -not (Test-Path (Join-Path $media $_)) }) -and $acl.AreAccessRulesProtected -and
            $service -and -not $wide -and -not ($service.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write)
    } {
        if (-not (Test-Path $media)) { throw "$media isn't there, is the drive plugged in?" }
        # A new drive lets every account write, services too, so those come off.
        icacls $media /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "${Owner}:(OI)(CI)M" '*S-1-5-20:(OI)(CI)RX'
        if ($LASTEXITCODE) { throw "icacls failed with $LASTEXITCODE" }
        icacls $media /remove:g '*S-1-5-11' '*S-1-5-32-545' '*S-1-1-0'
        if ($LASTEXITCODE) { throw "icacls failed with $LASTEXITCODE" }
        $folders | ForEach-Object { New-Item -ItemType Directory (Join-Path $media $_) -Force }
    }

    Step 'Jellyfin is installed as a service' { Get-Service $service } {
        winget install --id Jellyfin.Server -e --source winget --silent --disable-interactivity --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE) { throw "winget failed with $LASTEXITCODE" }
    }

    Step 'the service runs as NetworkService and starts with Windows' {
        $now = Get-CimInstance Win32_Service -Filter "Name='$service'"
        $now.StartName -eq 'NT AUTHORITY\NetworkService' -and $now.StartMode -eq 'Auto' -and $now.State -eq 'Running'
    } {
        & "$program\nssm.exe" set $service ObjectName 'NT AUTHORITY\NetworkService'
        Set-Service $service -StartupType Automatic
        Start-Service $service
    }

    if ($Mode -eq 'fix') { Wait-Jellyfin | Out-Null }

    Step 'Jellyfin has a login and its libraries' { (Info).StartupWizardCompleted } {
        if (-not $login) { $login = Ask-Login }
        $nvenc = Test-Nvenc
        Say "        converting on the graphics card: $(if ($nvenc) { 'on' } else { 'off, the service cannot use it' })"
        & "$PSScriptRoot\first-run.ps1" -Url $url -Media $media -Login $login -Nvenc:$nvenc
    }

    # Only differs after the media has moved to another drive or folder.
    Step "its libraries are on $media" {
        -not ('Movies', 'Shows' | Where-Object {
            $links = @(Get-ChildItem "$env:ProgramData\Jellyfin\Server\root\default\$_\*.mblink")
            $links.Count -ne 1 -or (Get-Content $links[0].FullName -Raw).Trim() -ne (Join-Path $media $_)
        })
    } { & "$PSScriptRoot\move-libraries.ps1" -Url $url -Media $media }

    # Last, so nobody else on the network can get to the setup wizard first.
    Step 'only the home network can reach port 8096' {
        $now = Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue
        $now -and $now.Enabled -eq 'True' -and $now.Action -eq 'Allow' -and
            ($now | Get-NetFirewallPortFilter).LocalPort -eq '8096' -and
            ($now | Get-NetFirewallAddressFilter).RemoteAddress -eq 'LocalSubnet'
    } {
        Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -Name $rule -DisplayName 'Jellyfin (home network)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8096 -RemoteAddress LocalSubnet -Program "$program\jellyfin.exe"
    }
}

if ($Mode -ne 'check') { Set-Content $log '' }
try {
    if ($Mode -eq 'remove') { Remove-Everything } else { Setup }
    if ($Mode -eq 'fix') { Say 'Done.'; Start-Sleep 3 }
} catch {
    Say "failed  $_"
    if ($Mode -ne 'check') { Read-Host 'Press Enter to close' }
    exit 1
}
exit [int] $script:drift
