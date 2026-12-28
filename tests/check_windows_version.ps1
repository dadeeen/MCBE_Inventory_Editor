# Read the actual PE resources with Windows, including the fixed numeric versions.
param([Parameter(Mandatory)][string[]] $Paths)
$ErrorActionPreference = 'Stop'
foreach ($path in $Paths) {
    $file = Get-Item -LiteralPath $path
    $info = $file.VersionInfo
    $expected = python -c "import json, sys; from scripts.windows_version import file_properties, project_version; print(json.dumps(file_properties(sys.argv[1], project_version())[1]))" $file.Name
    if ($LASTEXITCODE -ne 0) { throw "Cannot determine file properties for $path" }
    $fields = $expected | ConvertFrom-Json
    foreach ($key in $fields.PSObject.Properties.Name) {
        if ($info.$key -cne $fields.$key) { throw "Unexpected $key in $path ($($info.$key))" }
    }
    if ($info.FileVersionRaw -ne [version]$fields.FileVersion -or $info.ProductVersionRaw -ne [version]$fields.FileVersion) {
        throw "Unexpected fixed version in $path"
    }
}
