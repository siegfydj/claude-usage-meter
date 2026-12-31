# SETUP（新電腦重建清單）

1. 安裝 Claude Code、Git（Windows 要含 Git Bash）、Node.js。
2. 用量條外掛：`claude plugin install usage-meter --marketplace siegfydj/claude-usage-meter`（或用 meter-install 技能）。
3. claudemeter 外掛（狀態列畫面）：照它自己的說明安裝。
4. usage-guard：clone 本 repo，在根目錄執行 `node guard/usage-guard.mjs install`，重開 Claude Code。
5. 跟 Claude 對話一輪後執行 `bash ~/.claude/usage-guard/bin/run.sh status`，確認有讀數。

本 repo 不放任何金鑰或個人設定；`~/.claude/usage-guard/` 裡的讀數與狀態只存在本機。
