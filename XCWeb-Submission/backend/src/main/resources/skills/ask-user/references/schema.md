### tool:ask_user JSON 参数规范（Level 3 按需加载）
````tool:ask_user
{"title":"请先确认关键偏好","questions":[{"id":"q1","question":"你的预算范围是？","options":["经济实用","均衡主力","旗舰体验","先看对比"],"allowCustom":true},{"id":"q2","question":"核心使用场景是？","options":["日常办公","开发编译","影音娱乐"],"allowCustom":true}]}
````
- `id` 使用简短唯一标识（`q1`、`q2`、`q3`）；JSON 必须严格合法，禁止尾随逗号与注释。
