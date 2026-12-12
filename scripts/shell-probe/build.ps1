param([string]$Sdk = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\PrivateAssemblies")
$ErrorActionPreference = 'Stop'
$out = 'test-results/shell-probe'
New-Item -ItemType Directory -Force "$out/web" | Out-Null
$fx = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
foreach ($name in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Wpf.dll','WebView2Loader.dll') {
  Copy-Item -LiteralPath (Join-Path $Sdk $name) -Destination $out
}
& "$fx\csc.exe" /nologo /platform:x64 "/out:$out/probe.exe" "/r:$fx\WPF\PresentationCore.dll" "/r:$fx\WPF\PresentationFramework.dll" "/r:$fx\WPF\WindowsBase.dll" /r:System.Xaml.dll "/r:$out\Microsoft.Web.WebView2.Core.dll" "/r:$out\Microsoft.Web.WebView2.Wpf.dll" scripts\shell-probe\WebViewProbe.cs
exit $LASTEXITCODE