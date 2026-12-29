# Windows x64. The programme and its private catalogue always live outside the checkout.
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path $env:LOCALAPPDATA 'AssetLibrary2-HartHouse'),
    [string]$Packages = (Join-Path $env:LOCALAPPDATA 'AssetLibrary2-Packages'),
    [switch]$Download
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not [Environment]::Is64BitOperatingSystem -or $env:OS -ne 'Windows_NT') {
    throw 'This build needs 64-bit Windows.'
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$tar = Join-Path $env:WINDIR 'System32\tar.exe'
foreach ($tool in @($compiler, $tar)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Missing Windows tool: $tool" }
}

function Resolve-LocalPath([string]$Value) {
    if ($Value -notmatch '^[a-zA-Z]:[\\/]') { throw 'Use an absolute local drive path.' }
    $full = [IO.Path]::GetFullPath($Value).TrimEnd('\')
    if ($full.Length -lt 4 -or $full.Substring(2).Contains(':') -or $full -match '^[a-z]:\\Asset Library(\\|$)') {
        throw 'Choose a separate local folder away from the original application.'
    }
    $current = $full
    while ($current) {
        if (Test-Path -LiteralPath $current) {
            $entry = Get-Item -LiteralPath $current -Force
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked path: $current" }
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
    return $full
}
function Test-UnderPath([string]$Base, [string]$Child) {
    return ($Child + '\').StartsWith(($Base + '\'), [StringComparison]::OrdinalIgnoreCase)
}
$root = Resolve-LocalPath $PSScriptRoot
$target = Resolve-LocalPath $Destination
$cache = Resolve-LocalPath $Packages
if ((Test-UnderPath $root $target) -or (Test-UnderPath $root $cache) -or
    (Test-UnderPath $target $cache) -or (Test-UnderPath $cache $target)) {
    throw 'Keep the package cache, source repository and local app in separate folders.'
}
if (Test-Path -LiteralPath $target) { throw 'Choose a new -Destination. Existing folders are never replaced.' }
$parent = [IO.Path]::GetDirectoryName($target)
if (-not (Test-Path -LiteralPath $parent -PathType Container)) { throw 'Choose an existing parent folder.' }
foreach ($name in @('library.json','catalog.sqlite','Settings\library-location.json')) {
    if (Test-Path -LiteralPath (Join-Path $parent $name)) { throw 'Choose a parent outside existing libraries and applications.' }
}

$lock = Get-Content -LiteralPath (Join-Path $root 'runtime-lock.json') -Raw | ConvertFrom-Json
$archives = @{}
foreach ($spec in ($lock.binaries | Where-Object { $_.name -in @('Electron', 'Blender') })) {
    if ($spec.file -notmatch '^[a-zA-Z0-9_.-]+\.zip$' -or $spec.sha256 -notmatch '^[0-9a-f]{64}$' -or
        $spec.url -notmatch '^https://(github\.com/electron/electron/releases/download/|download\.blender\.org/release/)') {
        throw 'Unexpected runtime definition. Review runtime-lock.json.'
    }
    $archive = Resolve-LocalPath (Join-Path $cache $spec.file)
    if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
        if (-not $Download) { throw "Missing $archive. Supply -Download or specify a verified package cache with -Packages." }
        [void][IO.Directory]::CreateDirectory($cache)
        $partial = $archive + '.' + [guid]::NewGuid().ToString('N') + '.partial'
        Write-Host "Downloading $($spec.name) $($spec.version)"
        Invoke-WebRequest -Uri $spec.url -OutFile $partial -UseBasicParsing
        if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $spec.sha256) {
            throw 'Downloaded package failed verification. The partial file will not be used.'
        }
        [IO.File]::Move($partial, $archive)
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $spec.sha256) {
        throw "Invalid runtime archive: $archive"
    }
    $archives[$spec.name] = $archive
}
if ($archives.Count -ne 2) { throw 'Both runtime packages are required.' }

# Copy only release-listed source files. Ignore caches, untracked assets and local executables.
$sourceFiles = foreach ($line in (Get-Content -LiteralPath (Join-Path $root 'SHA256SUMS'))) {
    if ($line -cmatch '^[a-f0-9]{64}  src/([A-Za-z0-9_. -]+(?:/[A-Za-z0-9_. -]+)*)$') {
        $rel = $Matches[1]
        if (($rel.Split('/') | Where-Object { $_ -match '^\.+$|[. ]$' })) { throw "Invalid source path: $rel" }
        $from = Resolve-LocalPath (Join-Path $root "src\$rel")
        if (-not (Test-Path -LiteralPath $from -PathType Leaf)) { throw "Missing source: $rel" }
        [pscustomobject]@{Relative=$rel; Source=$from}
    }
}
if ($sourceFiles.Count -lt 60) { throw 'Source file list incomplete. Check SHA256SUMS.' }

Write-Host 'Extracting verified runtimes'
New-Item -Path $target -ItemType Directory -ErrorAction Stop | Out-Null
$app = Join-Path $target 'App'
$blender = Join-Path $target 'Blender'
$code = Join-Path $app 'resources\app'
[void][IO.Directory]::CreateDirectory($app)
[void][IO.Directory]::CreateDirectory($blender)
& $tar -xf $archives['Electron'] -C $app --exclude 'resources/default_app.asar'
if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath "$app\resources\default_app.asar")) { throw 'Electron extraction failed.' }
& $tar -xf $archives['Blender'] -C $blender --strip-components 1
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "$blender\blender.exe")) { throw 'Blender extraction failed.' }
[IO.File]::WriteAllText("$blender\.al2-worker-runtime",'2')
$electron = Join-Path $app 'Asset Library 2.exe'
[IO.File]::Move("$app\electron.exe", $electron)
foreach ($file in $sourceFiles) {
    $dest = Join-Path $code $file.Relative
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.File]::Copy($file.Source, $dest, $false)
}
foreach ($file in @('Guide.txt','Third party notices.txt')) { [IO.File]::Copy("$code\$file", "$target\$file") }
[IO.File]::Copy("$root\runtime-lock.json", "$target\runtime-lock.json")

Write-Host 'Compiling the process guard and launchers'
& $compiler /nologo /target:exe /platform:x64 /optimize+ /warn:4 "/out:$code\worker\WorkerHost.exe" "$root\tools\WorkerHost.cs"
if ($LASTEXITCODE -ne 0) { throw 'Worker host compilation failed.' }
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /r:System.Windows.Forms.dll "/win32icon:$code\icon.ico" "/out:$target\Asset Library 2.exe" "$root\tools\Launcher.cs"
if ($LASTEXITCODE -ne 0) { throw 'Desktop launcher compilation failed.' }
& $compiler /nologo /target:exe /define:CONSOLE /platform:x64 /optimize+ /r:System.Windows.Forms.dll "/win32icon:$code\icon.ico" "/out:$target\Library Tools.exe" "$root\tools\Launcher.cs"
if ($LASTEXITCODE -ne 0) { throw 'CLI compilation failed.' }

Write-Host 'Creating the Hart House library'
$previous = @{}
try {
    foreach ($key in @('NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE')) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $null, 'Process')
    }
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $electron "$root\tools\seed.cjs" "$target\Library" | Out-Host
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "$target\Library\catalog.sqlite")) {
        throw 'Sample preparation failed. Leave this build separate from your other libraries.'
    }
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
}
Write-Host "Ready. Launch $target\Asset Library 2.exe"
