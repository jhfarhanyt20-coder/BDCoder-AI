# Old command name "vibe": an alias of bdcoder.ps1, kept so existing scripts keep working.
& node (Join-Path $PSScriptRoot "cli\bdcoder.js") @args
exit $LASTEXITCODE
