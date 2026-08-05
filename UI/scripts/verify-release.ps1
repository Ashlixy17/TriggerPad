$ErrorActionPreference = 'Stop'

$releaseRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\Release'))
$resourcesRoot = Join-Path $releaseRoot 'win-unpacked\resources'
$defaultConfigPath = Join-Path $resourcesRoot 'defaults\config.json'
$defaultAudioPath = Join-Path $resourcesRoot 'defaults\audio'
$packagePath = Join-Path $PSScriptRoot '..\package.json'
$package = Get-Content -LiteralPath $packagePath -Raw -Encoding UTF8 | ConvertFrom-Json
$installerName = "TriggerPad-Setup-$($package.version).exe"
$installerPath = Join-Path $releaseRoot $installerName
$blockMapPath = "$installerPath.blockmap"
$latestPath = Join-Path $releaseRoot 'latest.yml'
$updateConfigPath = Join-Path $resourcesRoot 'app-update.yml'

# 原发布流程只要 electron-builder 返回成功就认为产物可发布，无法发现个人配置、
# 个人音频或失效的默认绑定已经被复制进 resources。这里直接检查解包后的真实产物，
# 让“干净默认配置存在、默认音频不存在”成为可重复执行的发布门禁，而非人工约定。
if (-not (Test-Path -LiteralPath $defaultConfigPath -PathType Leaf)) {
    throw "缺少发布默认配置：$defaultConfigPath"
}

if (Test-Path -LiteralPath $defaultAudioPath) {
    throw "发布产物不应包含默认音频目录：$defaultAudioPath"
}

# 客户端依赖 latest.yml 定位并校验安装器，blockmap 用于差分下载；三者必须来自同次构建。
foreach ($requiredUpdateFile in @($installerPath, $blockMapPath, $latestPath, $updateConfigPath)) {
    if (-not (Test-Path -LiteralPath $requiredUpdateFile -PathType Leaf)) {
        throw "缺少自动更新发布文件：$requiredUpdateFile"
    }
}

$latestMetadata = Get-Content -LiteralPath $latestPath -Raw -Encoding UTF8
if ($latestMetadata -notmatch "(?m)^version:\s*$([regex]::Escape($package.version))\s*$" -or
    $latestMetadata -notmatch [regex]::Escape($installerName)) {
    throw 'latest.yml 与当前 package.json 版本或安装器名称不一致'
}

$updateConfig = Get-Content -LiteralPath $updateConfigPath -Raw -Encoding UTF8
if ($updateConfig -notmatch '(?m)^provider:\s*github\s*$' -or
    $updateConfig -notmatch '(?m)^owner:\s*Ashlixy17\s*$' -or
    $updateConfig -notmatch '(?m)^repo:\s*TriggerPad\s*$') {
    throw '打包应用中的 GitHub 更新源配置不正确'
}

# Windows PowerShell 5.1 会把不带 BOM 的 UTF-8 JSON 当作系统代码页读取，
# 中文内容因此可能被破坏并导致 ConvertFrom-Json 报错。显式指定 UTF8 后，
# 校验对象与 Electron 实际按 UTF-8 读取的发布配置保持一致。
$defaultConfig = Get-Content -LiteralPath $defaultConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($property in $defaultConfig.PSObject.Properties) {
    if ($property.Name -eq 'Settings' -or $null -eq $property.Value) {
        continue
    }

    # 不能只判断属性值“看起来为空”：若事件遗漏 AudioName 字段，后续代码可能重新
    # 注入基础配置中的旧绑定。发布契约要求每个事件显式声明 AudioName=null，
    # 因此属性缺失和值非 null 都必须阻止发布。
    $audioNameProperty = $property.Value.PSObject.Properties['AudioName']
    if ($null -eq $audioNameProperty) {
        throw "$($property.Name) 缺少 AudioName 字段"
    }
    if ($null -ne $audioNameProperty.Value) {
        throw "$($property.Name).AudioName 不是 null"
    }
}

Write-Host '发布产物资源检查通过。'
