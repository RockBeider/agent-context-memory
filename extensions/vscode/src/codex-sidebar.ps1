param([Parameter(Mandatory)][int]$IdeProcessId)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$promptText = [Console]::In.ReadToEnd().Replace("`r`n", "`n")
if (!$promptText) { exit 1 }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Get-CodexComposer {
    $edit = [System.Windows.Automation.AutomationElement]::FocusedElement
    if (!$edit) { return }
    $info = $edit.Current
    if ($info.ProcessId -ne $IdeProcessId -or !$info.HasKeyboardFocus -or
        $info.IsOffscreen -or !$info.IsEnabled -or
        $info.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or
        $info.ClassName -notmatch '(^|\s)ProseMirror(\s|$)') { return }

    $node = $edit
    $chat = $false
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    while ($node = $walker.GetParent($node)) {
        $parent = $node.Current
        if ($parent.ProcessId -ne $IdeProcessId) { return }
        if ($parent.ControlType -ne [System.Windows.Automation.ControlType]::Document) { continue }
        if ($parent.Name -eq 'ChatGPT') { $chat = $true }
        if ($parent.AutomationId -eq 'active-frame') {
            if ($chat -and $parent.Name -eq 'Codex') { return $edit }
            return
        }
    }
}

$deadline = [DateTime]::UtcNow.AddSeconds(7)
do {
    $composer = Get-CodexComposer
    if ($composer) { break }
    Start-Sleep -Milliseconds 150
} while ([DateTime]::UtcNow -lt $deadline)
if (!$composer) { 'unavailable'; exit }

$value = $composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($value.Current.IsReadOnly -or !$composer.Current.HasKeyboardFocus) { 'unavailable'; exit }
if ($value.Current.Value.TrimEnd("`r", "`n").Length) { 'draft'; exit }
$value.SetValue($promptText)
Start-Sleep -Milliseconds 200
if ($value.Current.Value.Replace("`r`n", "`n").TrimEnd("`n") -ceq $promptText.TrimEnd("`n")) {
    'filled'
} else {
    'unverified'
}
