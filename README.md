# RPG 存档编辑器（本地版）

saveeditonline.com 的本地复刻版：**所有解析和编辑都在浏览器本地完成，文件不上传到任何服务器**，彻底解决国外服务器的访问速度问题。

## 支持的存档格式

| 格式 | 扩展名 | 引擎 | 说明 |
|------|--------|------|------|
| RPG Maker XP | `.rxdata` | Ruby Marshal 4.8 | 金钱/等级/物品/变量 |
| RPG Maker VX | `.rvdata` | Ruby Marshal 4.8 | 同上 |
| RPG Maker VX Ace | `.rvdata2` | Ruby Marshal 4.8 | 同上 |
| RPG Maker MV | `.rpgsave` | LZ-String + JSON | 同上 |
| RPG Maker MZ | `.rmmzsave` | zlib + JSON | 同上 |
| Ren'Py | `.save` | ZIP + Python pickle | store 变量（gold、好感度等） |
| 通用 | `.json` | JSON | 任意 JSON 存档 |
| 通用 | `.gz` | gzip | gzip 包装的上述任意格式 |

## 运行（本地）

```bash
node src/server.js          # 默认端口 3456
node src/server.js 8080     # 指定端口
# 然后浏览器打开 http://localhost:3456
```

无任何 npm 依赖（`npm install` 都不需要）。Node 18+。

## 部署到 EdgeOne

项目是纯静态 SPA（`public/` 目录：`index.html` + `app.js` + `engines.js`，所有解析编辑在浏览器完成，零后端），可直接部署到 EdgeOne Makers（原 EdgeOne Pages）。

方式一：**控制台上传**（最快，无需 Git）
1. `npm run build` 重新生成 `public/engines.js`（或直接用仓库里已生成的文件）
2. 打开 [EdgeOne 控制台](https://console.tencentcloud.com/edgeone) → 创建项目 → 上传部署
3. 直接拖入 `public/` 文件夹（`index.html` 必须在顶层），选生产环境即可

方式二：**CLI 部署**

```bash
npm run deploy   # = npx -y edgeone makers deploy public -n rpgsaveeditor
```
首次使用先 `npx -y edgeone login` 浏览器授权（CI 中用 `edgeone login -t <token>`）。

方式三：**Git 集成**（推送自动部署）
1. 把仓库推到 GitHub/Gitee/GitLab
2. EdgeOne 控制台 → 导入 Git 仓库 → 选择仓库
3. 构建配置已在 [edgeone.json](edgeone.json) 中声明：构建命令 `npm run build`，输出目录 `public`，Node 22
4. 之后每次 push 到主分支自动部署

`edgeone.json` 同时配置了响应头（`nosniff`、HTML 不缓存、JS 短缓存 + stale-while-revalidate）。注意：`_headers`/`_redirects` 文件不被 EdgeOne 支持，一切路由/头部规则都写在 `edgeone.json`。

> 通过"上传"创建的项目之后无法切换为 Git 集成；若以后想 push 自动部署，从一开始就用方式三创建项目。

> 免费额度参考：单项目 2 万个文件、单文件 25MB、共 40 个项目，本项目远低于限制。

## 功能

- **拖拽/点击上传**，自动识别格式
- **快速修改面板**：金钱、角色等级/HP/MP、物品数量（增删改）、开关、变量
- **Ren'Py 变量面板**：直接改 store 变量
- **完整数据树**：可折叠浏览整个存档结构（含 Marshal 对象/实例变量、pickle 结构）
- **字节级精确往返**：Ruby Marshal 存档未修改的部分重新序列化后与原文件逐字节一致（符号表、对象链接表顺序保持）
- 下载自动命名 `原名.edited.扩展名`

## 架构

```
src/
  marshal.js    Ruby Marshal 4.8 解析/序列化（字节级往返）
  rpgmaker.js   RPG Maker 游戏语义层（gold/items/actors/switches 访问器）
  lzstring.js   LZ-String (MIT, pieroxy) compressToBase64/decompressFromBase64
  pickle.js     Python pickle 协议 0-5 解析/再序列化（Ren'Py log）
  zip.js        ZIP 读写（Ren'Py 容器，保留未修改条目的原始数据）
  zlibjs.js     纯 JS DEFLATE/zlib/gzip（浏览器端 MZ 支持，无需 pako）
  bufferpoly.js 浏览器 Buffer polyfill（Node 端用原生 Buffer）
  formats.js    格式检测 + 加载/保存管线
  server.js     零依赖静态文件服务器 (node:http)
build.js        把 src/ 打包成 public/engines.js（无打包器）
public/         前端（index.html + app.js + engines.js）
```

## 测试

```bash
npm test    # 49 个测试：marshal 字节级往返（真实 Ruby 向量）、lzstring、
            # pickle、zlib、zip、格式检测集成、浏览器沙箱 bundle 测试
npm run build  # 重新生成 public/engines.js
```

## 注意事项

- **编辑前务必备份原始存档**
- Ren'Py 8.2+ 的存档含 `signatures` 签名。修改 `log` 后签名不再匹配，加载时游戏会弹一次确认框（选"是"即可继续）——这是 Ren'Py 的防篡改提醒，属正常现象
- RPG Maker 存档不含物品名称（名称在游戏数据库 `Items.rvdata2`/`items.json` 中），编辑器显示的是数据库 ID
- Unity/UE 等其他引擎格式未实现，可按同样架构扩展

## 许可

- 本项目代码：MIT
- LZ-String 算法：MIT © Pieroxy（src/lzstring.js 有注明）
