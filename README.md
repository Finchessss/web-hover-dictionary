# 网页本地英汉词典

一个面向英语学习入门者的 Chrome / Edge 扩展。阅读英文网页时，将鼠标悬停在单词上即可快速查看词典信息；需要时可以点击按钮朗读单词。

项目希望提供简单、轻量、低干扰的阅读辅助体验，减少复制单词、切换页面或打开其他词典带来的阅读中断。它不以替代专业词典或完整翻译工具为目标。

## Demo

![Web Hover Dictionary demo](assets/demo.gif)

## 主要功能

- 在普通 HTTP/HTTPS 网页的可见正文中悬停约 200ms 查词。
- 显示英文单词、音标、词性、中文释义和常见词形变化。
- 点击 tooltip 中的小型扬声器按钮朗读当前单词，不会自动播放。
- 使用本地 ECDICT 数据查词，hover 时不调用网络 API。
- 将完整词典拆分为 256 个哈希分片，并用最近 12 个分片的 LRU 缓存减少加载和内存开销。
- 忽略输入框、按钮、菜单、导航、可编辑区域以及 `code` / `pre` 等交互或代码内容。

本项目适合希望在正常网页阅读过程中快速了解陌生单词、又不想频繁离开当前页面的英语初学者。

## 安装

1. 下载或克隆本仓库。
2. Chrome 打开 `chrome://extensions`；Edge 打开 `edge://extensions`。
3. 开启“开发者模式”。
4. 点击“加载已解压的扩展程序”，选择本项目根目录。
5. 打开或刷新一个普通 HTTP/HTTPS 网页。

扩展不会在浏览器内部页面（例如扩展管理页）运行。更新本地代码后，需要在扩展管理页重新加载扩展，并刷新已经打开的网页。

## 使用方式

1. 将鼠标稳定悬停在正文中的英文单词上。
2. tooltip 出现后查看音标、词性和中文释义。
3. 如需发音，将鼠标移入 tooltip 并点击扬声器按钮。
4. 离开单词和 tooltip 后，提示会自动隐藏。

单词朗读使用浏览器和操作系统提供的 Web Speech API，语言设置为英语。扩展本身不接入在线语音 API；实际可用音色由浏览器和操作系统决定。

## 当前状态

当前版本为 **v0.3.0**，已实现普通网页 hover 查词和按需单词朗读。现阶段没有设置页、整句翻译、AI 翻译、生词本、账户、云同步、右键菜单、语速或音色选择。

## 轻量化设计

- 词典数据随扩展保存在本地，查询时不扫描原始 CSV。
- 单词经过标准化后使用 FNV-1a 哈希定位到一个 JSON 分片，只加载查询所需分片。
- 每个网页标签页的 content script 独立维护小型 LRU 分片缓存。
- 没有后台轮询、远程服务或常驻服务器依赖。
- tooltip 使用 Shadow DOM 隔离样式，尽量不影响网页自身布局和交互。

## 项目结构

```text
manifest.json                 扩展清单
assets/demo.gif               插件使用效果演示
src/content.js                hover、分词、查询、tooltip 和朗读逻辑
src/tooltip.css               Shadow DOM 内的 tooltip 样式
dictionary/00.json..ff.json   ECDICT 哈希分片
dictionary/meta.json          词典构建信息与分片统计
scripts/build_dictionary.py   从 ecdict.csv 重建分片
scripts/smoke_test.mjs        词典完整性、哈希与查询性能检查
ECDICT-LICENSE.txt            ECDICT 数据源许可文本
```

## 词典数据

词典数据来自 [ECDICT](https://github.com/skywind3000/ECDICT)。本仓库保留 `word`、`phonetic`、`translation`、`pos` 和 `exchange` 字段，共 770,611 条记录；没有按词频删除低频词。

ECDICT 的许可与 attribution 见 [ECDICT-LICENSE.txt](ECDICT-LICENSE.txt)。该文件说明第三方词典数据的授权，与本项目源代码的许可证分别适用。

如需从本地 `ecdict.csv` 重建分片，需要 Python 3.10+：

```powershell
python scripts/build_dictionary.py "<path-to-ECDICT>\ecdict.csv"
```

构建完成后可使用 Node.js 运行冒烟测试：

```powershell
node scripts/smoke_test.mjs
```

## Acknowledgements

本项目使用 [ECDICT](https://github.com/skywind3000/ECDICT) 提供的英语词典数据。感谢 ECDICT 项目及其贡献者开放并维护这些数据。

ECDICT 数据按照其 MIT License 使用，本仓库已在 [ECDICT-LICENSE.txt](ECDICT-LICENSE.txt) 中单独保留原始许可证声明。ECDICT 是独立的第三方项目，其数据许可与 Web Hover Dictionary 自身的 MIT License 分别适用。

## License

本项目源代码采用 [MIT License](LICENSE)，Copyright (c) 2026 Finchessss。

项目包含的 ECDICT 词典数据继续遵循其自身许可，详情见 [ECDICT-LICENSE.txt](ECDICT-LICENSE.txt)。项目代码的 MIT License 不替代或混淆第三方数据的许可与 attribution。

## 后续方向

项目将继续以小范围、低复杂度改进为主。可能的方向包括浏览器兼容性与可访问性完善、发布打包流程，以及在确有需要时增加少量可选控制；目前没有确定的功能承诺。
