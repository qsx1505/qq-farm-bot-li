# 游戏配置快照（mainscene@88698）

来源：`https://cdn-resource.nqf.qq.com/release/remote/mainscene/config.88698.json`
（版本号取自 farm-capture 代理日志 `mitm.go` 的 `>>> GET` 记录）

下载方式（需要一个含 `assets.server` + `bundleVers` 的 settings.json）：
```bash
mkdir -p /tmp/wxsrc/src
cat > /tmp/wxsrc/src/settings.json <<'JSON'
{"assets":{"server":"https://cdn-resource.nqf.qq.com/release/",
 "bundleVers":{"mainscene":"88698","extraRes":"08104"},
 "remoteBundles":["mainscene","extraRes"]}}
JSON
node tools/download-game-config.js --source /tmp/wxsrc --output /tmp/newcfg
```
配置是 XOR 加密 + base64 的，解密键在工具里（`NQF_SHANGXIANDAMAI_#2026_SECURE`）。

## 关键表

- `BookProgressReward.json` — **旅行纪念的收集奖励**：
  `required_unique_card_count` → `rewards`，只有 10/20/30/40 四档，给金豆豆（1005）。
  对应 `CardBook.json`：`{"id":1,"name":"四川图册"}`。
  之前 `tools/build-travel-data.js` 是照界面文案手抄的（5/10/20/30/40 → 点券/熊有成竹），
  把战令的数值（688、300、熊有成竹）串了进来，已按本表修正。
- `GrowthFundTierConfig.json` — 战令档位，字段 `free_reward`（免费轨）/ `reward_show`（进阶轨）
  直接证实了协议里 `field 5 = 免费`、`field 3 = 进阶`。
- `TravelToy.json` — 本版 4 条，线上 activity-data 是 5 条，说明 12/11 活动配置又更新过。
  若要精确到当前版本，需重新抓包拿最新 bundleVers。

注意：这是 2026-12-06 的配置。川蜀纪行 12/11 上线后配置有变动（玩具 4→5），
收集奖励是否调整过未知。需要更精确时应重新抓一次。
