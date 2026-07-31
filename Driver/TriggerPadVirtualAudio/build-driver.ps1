param(
    [ValidateSet("Debug", "Release")]
    [string]$Configuration = "Debug",

    [ValidateSet("x64")]
    [string]$Platform = "x64",

    [switch]$SkipCatalogSigning
)

$ErrorActionPreference = "Stop"

# 修改原因：WDK 命令分散在 Visual Studio 和 Windows Kits 目录中，手工执行容易遗漏 INF 校验或目录生成。
# 达成目标：用一条命令完成驱动重建、Universal INF 校验、Inf2Cat 可签名性测试和测试目录签名。
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$driverProject = Join-Path $projectRoot "sysvad\TabletAudioSample\TabletAudioSample.vcxproj"
$outputDirectory = Join-Path $projectRoot "sysvad\TabletAudioSample\$Platform\$Configuration"
$catalogPath = Join-Path $outputDirectory "TriggerPadVirtualAudio.cat"

$msbuildPath = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\amd64\MSBuild.exe"
if (-not (Test-Path -LiteralPath $msbuildPath)) {
    throw "未找到 Visual Studio 2022 Build Tools 的 64 位 MSBuild：$msbuildPath"
}

$windowsKitsRoot = "${env:ProgramFiles(x86)}\Windows Kits\10"
$kitVersion = Get-ChildItem -LiteralPath (Join-Path $windowsKitsRoot "bin") -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    Select-Object -First 1

if ($null -eq $kitVersion) {
    throw "未找到已安装的 Windows Driver Kit 工具目录。"
}

$inf2CatPath = Join-Path $kitVersion.FullName "x86\Inf2Cat.exe"
$signToolPath = Join-Path $kitVersion.FullName "x64\SignTool.exe"
if (-not (Test-Path -LiteralPath $inf2CatPath) -or -not (Test-Path -LiteralPath $signToolPath)) {
    throw "当前 WDK 缺少 Inf2Cat.exe 或 SignTool.exe。"
}

& $msbuildPath $driverProject /m /t:Rebuild "/p:Configuration=$Configuration" "/p:Platform=$Platform" /v:minimal
if ($LASTEXITCODE -ne 0) {
    throw "TriggerPad 虚拟音频驱动编译或 INF 校验失败。"
}

& $inf2CatPath "/driver:$outputDirectory" /os:10_X64
if ($LASTEXITCODE -ne 0) {
    throw "Inf2Cat 可签名性校验失败。"
}

if (-not $SkipCatalogSigning) {
    # 修改原因：Debug 构建生成的 SYS 已由 WDK 测试证书签名，CAT 也必须使用同一开发证书才能进入安装测试。
    # 达成目标：自动选择仍有效且带私钥的 WDK 测试证书完成目录签名；不修改系统证书信任关系。
    $testCertificate = Get-ChildItem Cert:\CurrentUser\My |
        Where-Object {
            $_.HasPrivateKey -and
            $_.NotAfter -gt (Get-Date) -and
            $_.Subject -like "*WDKTestCert*"
        } |
        Sort-Object NotAfter -Descending |
        Select-Object -First 1

    if ($null -eq $testCertificate) {
        throw "未找到可用于目录签名的 WDK 测试证书；可使用 -SkipCatalogSigning 只生成未签名 CAT。"
    }

    & $signToolPath sign /sha1 $testCertificate.Thumbprint /fd SHA256 $catalogPath
    if ($LASTEXITCODE -ne 0) {
        throw "TriggerPadVirtualAudio.cat 测试签名失败。"
    }
}

Write-Host "驱动包已生成：$outputDirectory"
Write-Host "注意：脚本不会安装驱动，也不会把测试证书加入系统受信任根。"
