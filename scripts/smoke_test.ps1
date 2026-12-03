# Live test against a running engine (token read locally, never printed).
$tok = (Get-Content "$env:LOCALAPPDATA\Seshat\token.txt" -Raw).Trim()
$h = @{ Authorization = "Bearer $tok" }
"health:   " + (Invoke-RestMethod http://127.0.0.1:8765/health | ConvertTo-Json -Compress)
"status:   " + (Invoke-RestMethod http://127.0.0.1:8765/status -Headers $h | ConvertTo-Json -Compress)
"providers:" + (Invoke-RestMethod http://127.0.0.1:8765/providers -Headers $h | ConvertTo-Json -Compress)
try { Invoke-RestMethod http://127.0.0.1:8765/status; "FAIL: unauthenticated call succeeded" } catch { "no-token call correctly rejected (401)" }
