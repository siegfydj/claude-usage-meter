# usage-meter

Claude Code 外掛：在輸入框上方常駐顯示 Claude 方案的 5 小時與每週額度使用率和重置時間，每輪對話後自動更新；額度到 80%、95% 時各提醒一次。

```
5小時 █░░░░░░░░░ 3%  4時12分後重置    每週 ████░░░░░░ 38%  5天2時後重置
```

## 安裝

在終端機的 Claude Code 對話中輸入：

```
/plugin install usage-meter --marketplace siegfydj/claude-usage-meter
```

或在 shell 執行：

```
claude plugin install usage-meter --marketplace siegfydj/claude-usage-meter
```

桌面 app：按輸入框旁的 + → Plugins → Add marketplace，填 `siegfydj/claude-usage-meter`，再 Add plugin。

## usage-guard：用量到 90% 先收尾、95% 自動暫停

`guard/` 是一組獨立的狀態列腳本和全域 hooks，和上面的 usage-meter 外掛分開安裝。

- **讀用量**：Claude Code 給狀態列的資料裡有 `rate_limits.five_hour` / `seven_day`（百分比與重置時間）。`statusline` 模式把它存到 `~/.claude/usage-guard/cache.json`，畫面照樣交給 claudemeter 顯示（找不到時用安裝前原本的狀態列，再不行就印一行簡單讀數）。
- **90% 收尾**（PostToolUse）：任一項到 90% 時提醒 Claude 先在本機 commit、更新 NOTES.md、回報重置時間再停；之後每 10 次工具呼叫再提醒一次。
- **95% 強制停**（PostToolUse）：回傳 `continue: false`，結束這一輪。
- **不開新的一輪**（UserPromptSubmit）：已到 90% 時擋下新訊息，排程任務也一樣。真的要做，在訊息裡加「#不管用量」。
- **開工前配速**（UserPromptSubmit，未到 90% 時）：每則訊息前附一行精算給 Claude：每週剩多少到 90%、離重置多久、平均每天可用幾 %、最近每小時用掉多少、照這速度幾小時後到 90%，以及判斷（寬裕／偏緊／停損）。Claude 要開始分析或較大的工作前，先估這次會用掉每週額度幾 %，用 `pace <預估%>` 判斷可做、縮小範圍或停。
- 讀數超過 15 分鐘沒更新、已過重置時間、或讀不到檔時一律放行，不會誤停。

### 安裝

需要 node 與 bash（Windows 用 Git Bash）。在 repo 根目錄執行：

```
node guard/usage-guard.mjs install
```

會把腳本複製到 `~/.claude/usage-guard/bin/`，並修改 `~/.claude/settings.json`（原檔先備份成 `settings.json.usage-guard-backup`）：狀態列改成 usage-guard，加上 PostToolUse 與 UserPromptSubmit 兩個 hook。重開 Claude Code 後生效。

### 其他指令

```
bash ~/.claude/usage-guard/bin/run.sh status      # 看目前讀數與門檻
bash ~/.claude/usage-guard/bin/run.sh pace 3      # 精算：這次預估用掉每週 3%，撐不撐得到重置
node guard/usage-guard.mjs uninstall              # 移除並還原原本的狀態列
touch ~/.claude/usage-guard/off                   # 暫時關閉（刪掉這個檔就恢復）
```

門檻可用環境變數調整：`USAGE_GUARD_WARN`（預設 90）、`USAGE_GUARD_STOP`（95）、`USAGE_GUARD_MAX_AGE_MIN`（15）、`USAGE_GUARD_REMIND_EVERY`（10）。
