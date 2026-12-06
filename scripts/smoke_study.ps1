# Live test of Phase 4a against a running engine and your real provider (uses your configured Gemini key and billing guard).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\smoke_study.ps1 -Vault "C:\...\test-vault" -Note "Notes\Some note.md"
param([Parameter(Mandatory=$true)][string]$Vault, [Parameter(Mandatory=$true)][string]$Note, [int]$Questions = 3)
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
"1) generating a $Questions-question quiz from '$rel' ..."
$quiz = Call "POST" "/quiz/generate" @{ vault_path = $Vault; note = @{ path = $rel; content = $content }; num_questions = $Questions }
"   provider: $($quiz.provider) / $($quiz.model)   warnings: $($quiz.warnings -join '; ')"
$quiz.questions | ForEach-Object { "   [$($_.index + 1)] ($($_.type)) $($_.prompt)"; if ($_.options.Count) { $_.options | ForEach-Object { "        - $_" } } }
if ($quiz.questions | Where-Object { $_.PSObject.Properties.Name -contains "answer" -or $_.PSObject.Properties.Name -contains "explanation" }) { Write-Host "FAIL: answers were sent with the questions" -ForegroundColor Red } else { "   OK: questions arrived without answers" }
$q = $quiz.questions[0]
"2) answering question 1 ..."
if ($q.type -eq "mcq") { $ans = 0 } elseif ($q.type -eq "true_false") { $ans = $true } else { $ans = "my best attempt" }
$r = Call "POST" "/quiz/answer" @{ vault_path = $Vault; session_id = $quiz.session_id; question_id = $q.id; answer = $ans }
"   verdict: $($r.verdict) (score $($r.score))   correct answer: $($r.correct_answer)"
"   feedback: $($r.feedback)"
"   sources:  $(($r.sources | ForEach-Object { $_.link }) -join ', ')"
"3) flashcards ..."
$deck = Call "POST" "/flashcards/generate" @{ vault_path = $Vault; note = @{ path = $rel; content = $content }; num_cards = 3 }
$deck.cards | ForEach-Object { "   Q: $($_.front)   A: $($_.back)" }
$null = Call "POST" "/flashcards/review" @{ vault_path = $Vault; card_id = $deck.cards[0].id; rating = "good" }
"4) progress:"
(Call "GET" "/study/progress?vault_path=$([uri]::EscapeDataString($Vault))" $null) | ConvertTo-Json -Depth 6
