param(
    [string]$BuildToolsVersion = "35.0.0",
    [string]$PlatformVersion = "android-35"
)

$ErrorActionPreference = "Stop"

$AndroidDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot   = Split-Path -Parent $AndroidDir
$AppDir     = Join-Path $AndroidDir "app\src\main"
$JavaDir    = Join-Path $AppDir "java"
$AssetsDir  = Join-Path $AppDir "assets"
$BuildDir   = Join-Path $AndroidDir "app\build\manual"
$ResDir     = Join-Path $AppDir "res"
$Manifest   = Join-Path $AppDir "AndroidManifest.xml"
$DistHtml   = Join-Path $RepoRoot "dist\index.html"
$OutApk     = Join-Path $RepoRoot "OmniVault-TV.apk"

$SdkDir     = Join-Path $env:LOCALAPPDATA "Android\Sdk"
$BuildTools = Join-Path $SdkDir "build-tools\$BuildToolsVersion"
$AndroidJar = Join-Path $SdkDir "platforms\$PlatformVersion\android.jar"

$Aapt2      = Join-Path $BuildTools "aapt2.exe"
$D8         = Join-Path $BuildTools "d8.bat"
$ZipAlign   = Join-Path $BuildTools "zipalign.exe"
$ApkSigner  = Join-Path $BuildTools "apksigner.bat"
$Keystore   = Join-Path $env:USERPROFILE ".android\debug.keystore"

foreach ($p in @($DistHtml, $AndroidJar, $Aapt2, $D8, $ZipAlign, $ApkSigner)) {
    if (-not (Test-Path $p)) {
        throw "Missing required file: $p"
    }
}

$SplitChunks = Get-ChildItem -Path (Join-Path $RepoRoot "dist\assets") -Filter "*.js" -ErrorAction SilentlyContinue
if (-not $SplitChunks -or $SplitChunks.Count -lt 2) {
    throw "dist/assets/ does not contain code-split JS chunks. Run 'npm run build:apk' before build-apk.ps1."
}

if (-not (Test-Path $Keystore)) {
    New-Item -ItemType Directory -Force -Path (Split-Path $Keystore) | Out-Null
    & keytool -genkeypair -v -keystore $Keystore -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

Write-Host "[1/6] Staging dist/* into android assets..."
if (Test-Path $AssetsDir) { Remove-Item -Recurse -Force $AssetsDir }
New-Item -ItemType Directory -Force -Path $AssetsDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $RepoRoot "dist\*") $AssetsDir

Write-Host "[2/6] Cleaning manual build directory..."
if (Test-Path $BuildDir) { Remove-Item -Recurse -Force $BuildDir }
$CompiledRes = Join-Path $BuildDir "res_compiled"
$GenDir      = Join-Path $BuildDir "gen"
$ClassesDir  = Join-Path $BuildDir "classes"
$DexDir      = Join-Path $BuildDir "dex"
foreach ($d in @($CompiledRes, $GenDir, $ClassesDir, $DexDir)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

Write-Host "[3/6] Compiling & linking resources with aapt2..."
& $Aapt2 compile --dir $ResDir -o (Join-Path $CompiledRes "resources.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

$BaseApk = Join-Path $BuildDir "base.apk"
& $Aapt2 link `
    -o $BaseApk `
    -I $AndroidJar `
    --manifest $Manifest `
    --java $GenDir `
    -A $AssetsDir `
    --auto-add-overlay `
    --min-sdk-version 21 `
    --target-sdk-version 35 `
    (Join-Path $CompiledRes "resources.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "[4/6] Compiling all Java sources (JDK 17 -> bytecode 11) and dexing with d8..."
$AppJavaFiles = Get-ChildItem -Recurse -Filter "*.java" $JavaDir | Select-Object -ExpandProperty FullName
$RJavaFiles   = Get-ChildItem -Recurse -Filter "R.java" $GenDir | Select-Object -ExpandProperty FullName
$JavaFiles    = @($AppJavaFiles) + @($RJavaFiles)
Write-Host ("      Sources: " + (($JavaFiles | ForEach-Object { Split-Path -Leaf $_ }) -join ", "))
& javac --release 11 -encoding UTF-8 -Xlint:unchecked -classpath $AndroidJar -d $ClassesDir $JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

$ClassFiles = Get-ChildItem -Recurse -Filter "*.class" $ClassesDir | Select-Object -ExpandProperty FullName
& $D8 --min-api 21 --lib $AndroidJar --output $DexDir $ClassFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "[5/6] Packaging classes.dex, aligning with zipalign, and signing with apksigner..."
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$UnalignedApk = Join-Path $BuildDir "unaligned.apk"
Copy-Item -Force $BaseApk $UnalignedApk
$zip = [System.IO.Compression.ZipFile]::Open($UnalignedApk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    # Normalize any Windows backslash asset paths from aapt2 so Android AssetManager.open() finds split chunks
    $badEntries = @($zip.Entries | Where-Object { $_.FullName -like "*\*" })
    foreach ($entry in $badEntries) {
        $fixedName = $entry.FullName -replace '\\', '/'
        $ms = New-Object System.IO.MemoryStream
        $src = $entry.Open()
        try { $src.CopyTo($ms) } finally { $src.Dispose() }
        $bytes = $ms.ToArray()
        $ms.Dispose()
        $entry.Delete()
        $newEntry = $zip.CreateEntry($fixedName, [System.IO.Compression.CompressionLevel]::Optimal)
        $dst = $newEntry.Open()
        try { $dst.Write($bytes, 0, $bytes.Length) } finally { $dst.Dispose() }
    }
    $dexPath = Join-Path $DexDir "classes.dex"
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dexPath, "classes.dex", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
} finally {
    $zip.Dispose()
}

$AlignedApk = Join-Path $BuildDir "aligned.apk"
& $ZipAlign -f -p 4 $UnalignedApk $AlignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

& $ApkSigner sign `
    --ks $Keystore `
    --ks-key-alias androiddebugkey `
    --ks-pass pass:android `
    --key-pass pass:android `
    --v1-signing-enabled true `
    --v2-signing-enabled true `
    --v3-signing-enabled true `
    --out $OutApk `
    $AlignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

Write-Host "[6/6] Verifying APK signature and metadata..."
& $ApkSigner verify --print-certs --verbose $OutApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

$Aapt = Join-Path $BuildTools "aapt.exe"
if (Test-Path $Aapt) {
    & $Aapt dump badging $OutApk | Select-Object -First 30
}

$fi = Get-Item $OutApk
Write-Host ""
Write-Host "SUCCESS: $($fi.FullName) ($($fi.Length) bytes)"
