# 「设置 → 通用」有「诊断与使用统计」。

外观之后一节，卡片里是「上传错误诊断」和「发送使用情况统计」两个开关（各带一句说明）和「诊断编号」（打开诊断时才有）；卡片下一段说明只发送什么、从不发送什么，以及关闭会删掉未发出的记录。不上报的版本（dev 构建或没配置上报去处）只写一句「这个版本的 Catch 不发送诊断和使用统计。」。（ADR-0009；见 `extra-settings-general-telemetry.png`、`extra-settings-general-not-reporting.png`）
