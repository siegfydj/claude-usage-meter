# NOTES

## 進度
- 2026-11-10：usage-meter 外掛 v0.1.0（狀態列上方顯示 5 小時與每週用量，80%/95% 提醒）。
- 2026-12-31：新增 `guard/` usage-guard（用量 90% 收尾、95% 強制停、90% 以上不開新的一輪）。已用同格式假資料和 claudemeter 0.5.0 實際腳本跑過完整流程測試。
- 2026-12-31：加開工前配速檢查（pace 模式與 UserPromptSubmit 注入）：每 5 分鐘記一筆取樣（留 48 小時），算最近燃燒速度、每天可用量與停損判斷。

## 待辦
- [ ] 在 X300 安裝並確認：狀態列與全域 hooks 在終端機、桌面 app Code 分頁、遠端控制、夜間排程是否都會觸發（夜間排程的工作階段紀錄顯示 plugins 為空）。
- [ ] 確認 X300 上 node 與 Git Bash 都在 PATH。
- [ ] 視需要更新 meter-install 技能，讓新電腦一併安裝 usage-guard。

## 部署
- usage-meter 外掛：見 README「安裝」。
- usage-guard：`node guard/usage-guard.mjs install`，重開 Claude Code。驗證：`bash ~/.claude/usage-guard/bin/run.sh status` 的 `ageMinutes` 應該接近 0。
