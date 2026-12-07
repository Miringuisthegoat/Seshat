# Live test of Phase 4c against a running engine and your real provider (uses your configured Gemini key and billing guard).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\smoke_exam.ps1 -Vault "C:\...\test-vault" -Note "Notes\Some note.md"
param([Parameter(Mandatory=$true)][string]$Vault, [Parameter(Mandatory=$true)][string]$Note, [int]$Questions = 5)
$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:8765"
$tok = (Get-Content "$env:LOCALAPPDATA\Seshat\token.txt" -Raw).Trim()
$h = @{ Authorization = "Bearer $tok" }
function Call($method, $path, $body) {
  try {
    if ($null -ne $body) {
      $bytes = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress))
      return Invoke-RestMethod "$base$path" -Method $method -Headers $h -ContentType "application/json; charset=utf-8" -Body $bytes
    }
    return Invoke-RestMethod "$base$path" -Method $method -Headers $h
  } catch { Write-Host ("ENGINE ERROR: " + $_.ErrorDetails.Message) -ForegroundColor Red; throw }
}
$content = Get-Content (Join-Path $Vault $Note) -Raw -Encoding UTF8
$rel = $Note -replace "\\", "/"
"1) creating a $Questions-question, 20-mark, 15-minute paper from '$rel' ..."
$p = Call "POST" "/exam/generate" @{ vault_path = $Vault; note = @{ path = $rel; content = $content }; num_questions = $Questions; total_marks = 20; duration_minutes = 15 }
"   $($p.exam.title): $($p.questions.Count) questions, $($p.exam.total_marks) marks   warnings: $($p.warnings -join '; ')"
$p.questions | ForEach-Object { "   [$($_.index + 1)] ($($_.type), $($_.marks) marks) $($_.section)`n       $($_.prompt)" }
if ($p.questions | Where-Object { $_.PSObject.Properties.Name -contains "answer" -or $_.PSObject.Properties.Name -contains "marking_scheme" -or $_.PSObject.Properties.Name -contains "explanation" }) { Write-Host "FAIL: the paper leaks answers" -ForegroundColor Red } else { "   OK: paper has no answers or marking scheme" }
"2) starting the clock ..."
$s = Call "POST" "/exam/start" @{ vault_path = $Vault; exam_id = $p.exam.id }
"   remaining: $($s.exam.remaining_seconds) s"
"3) answering (first option / True / a short attempt) and submitting ..."
$answers = @{}
foreach ($q in $p.questions) {
  if ($q.type -eq "mcq") { $answers[$q.id] = 0 } elseif ($q.type -eq "true_false") { $answers[$q.id] = $true } else { $answers[$q.id] = "My best attempt from memory." }
}
$r = Call "POST" "/exam/grade" @{ vault_path = $Vault; exam_id = $p.exam.id; answers = $answers }
"   SCORE: $($r.score) / $($r.total) ($([math]::Round($r.percent * 100))%)  band: $($r.band)  time used: $($r.elapsed_seconds) s  grader: $($r.grader.provider)/$($r.grader.model)"
$r.questions | ForEach-Object { "   [$($_.index + 1)] $($_.awarded)/$($_.marks)  $($_.feedback)" }
"   revise: $(($r.revision | ForEach-Object { $_.topic }) -join ', ')"
"4) progress (exams):"
(Call "GET" "/study/progress?vault_path=$([uri]::EscapeDataString($Vault))" $null).exams | ConvertTo-Json -Depth 5
