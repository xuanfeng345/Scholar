param([Parameter(Mandatory=$true)][string]$Path,[string]$SessionName='qa-session.json')
$ErrorActionPreference='Stop'
$ScholarRoot=Split-Path -Parent $PSScriptRoot
$ScholarTarget=[IO.Path]::GetFullPath($Path)
$ScholarQaRoot=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build'))+[IO.Path]::DirectorySeparatorChar
if(-not $ScholarTarget.StartsWith($ScholarQaRoot,[StringComparison]::OrdinalIgnoreCase)){throw 'QA dialog automation accepts only project .build paths'}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if($SessionName -notmatch '^[a-z-]+\.json$'){throw 'Invalid QA session filename'}
$ScholarSession=Get-Content (Join-Path (Join-Path $ScholarRoot '.build') $SessionName) -Raw|ConvertFrom-Json
$ScholarCondition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$ScholarSession.pid)
$ScholarEditId=[System.Windows.Automation.OrCondition]::new([System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'1148'),[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'1001'))
$ScholarEditType=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
$ScholarDialog=$null
$ScholarEdit=$null
for($ScholarAttempt=0;$ScholarAttempt -lt 100 -and -not $ScholarEdit;$ScholarAttempt++) {
    $ScholarWindows=[System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$ScholarCondition)
    foreach($ScholarWindow in $ScholarWindows){
        if($ScholarWindow.Current.ClassName -eq '#32770'){
            $ScholarCandidate=$ScholarWindow.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.AndCondition]::new($ScholarEditId,$ScholarEditType))
            if($ScholarCandidate){$ScholarDialog=$ScholarWindow;$ScholarEdit=$ScholarCandidate;break}
        }
    }
    if(-not $ScholarEdit){Start-Sleep -Milliseconds 100}
}
if(-not $ScholarEdit){throw 'Native filename field unavailable'}
$ScholarEdit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($ScholarTarget)
$ScholarButtonId=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'1')
$ScholarButtonType=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
$ScholarButton=$ScholarDialog.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.AndCondition]::new($ScholarButtonId,$ScholarButtonType))
if(-not $ScholarButton){throw 'Native confirm button unavailable'}
$ScholarButton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
'Native dialog confirmed for isolated QA file'
