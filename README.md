<h1 align="center">360AI云盘 for Zotero</h1>

<p align="center">
  <img src="cloud-drive-logo.png" alt="360AI Cloud Disk" width="320">
</p>

<p align="center">
  <strong>将文献附件存储在 360AI云盘，通过 Zotero 在多台电脑间同步。</strong><br>
  <em>Store your research attachments in 360AI Cloud Disk and sync them across computers with Zotero.</em>
</p>

---

360AI云盘 for Zotero 是面向 Zotero 桌面用户的云盘插件。通过浏览器登录云盘，确认后即可填写 WebDAV 地址和用户名，配合 Zotero 自带的文件同步功能，让 PDF、图片等文献附件随文献库在多台电脑间同步。

### 核心功能

- **文献附件云端存储**：使用 360AI云盘 WebDAV 存储个人文献库附件，通过 Zotero 上传和下载。
- **浏览器授权登录**：在云盘网页完成登录和授权，再返回 Zotero 继续配置。
- **简化同步配置**：确认后自动填写 WebDAV 地址和用户名，并打开 Zotero 的同步设置，方便补全密码和验证服务器。
- **上传大小检查**：上传前检查原始附件和上传包，限制由 `Webdav.getLoginInfo` 返回并按账户生效；接口异常时使用 300 MiB 默认值，超过限制时提示原因并保留本地文件。
- **账户与配置查看**：在插件设置中查看登录状态、复制 WebDAV 地址或用户名，以及访问官网和反馈页面。

### 安装与使用

需要 **Zotero 7–10 桌面版**、Zotero 账号和 360AI云盘账号。

1. 下载 `360aicloud.xpi`。
2. 在 Zotero 中打开 **工具 → 插件**（部分版本显示为“附加组件”），点击右上角齿轮，选择 **从文件安装插件**，选中 `.xpi` 文件。
3. 打开 **设置 → 360AI云盘**，点击 **登录云盘**，在浏览器中完成授权。
4. 授权后返回 Zotero；若未自动打开，点击网页上的 **返回原应用**，并允许浏览器打开 Zotero。
5. 在自动配置提示中选择 **写入**，插件会填写 WebDAV 地址和用户名，并打开 Zotero 的 **同步** 设置。
6. 在文件同步区域手动填写 **云盘密码**，检查服务器地址并验证服务器。
7. 确认已登录 Zotero 账号、文件同步方式选择为 **WebDAV**，服务器验证通过后，点击 Zotero 的同步按钮开始同步。

其他电脑需要分别安装插件并完成配置，使用相同的 Zotero 账号和云盘账号。

### 同步范围

| 内容 | 负责同步的服务 |
| --- | --- |
| 文献条目、笔记等文献库数据 | Zotero 账号同步 |
| 个人文献库中的已存储附件 | 360AI云盘 WebDAV，由 Zotero 执行文件同步 |
| 群组文献库附件 | 按 Zotero 的群组文件同步规则处理 |

同步时机、进度、冲突处理与失败重试沿用 Zotero 自带的机制。仅链接到本机路径的附件不会通过 WebDAV 同步，需要先在 Zotero 中转换为已存储附件。

### 文件大小限制

- 单文件（含上传包）大小上限由 WebDAV 登录信息接口返回，插件按 `max_file_bytes`（字节）换算显示。
- 接口字段缺失、非法或请求失败时使用 **300 MiB** 默认值，按 `300 × 1024 × 1024` 字节计算；刷新失败时保留当前账户最后一次有效限制。
- 原始附件和最终上传包都必须在当前上限以内。
- 超限时会报错并阻止该附件上传，本地原件保留；提示用户压缩文件后重试，或到回收站永久删除该文件。
- 此限制用于 360AI云盘 WebDAV 上传，不限制在 Zotero 本地保存大文件。

### 账户与密码

- 插件保存云盘登录状态，WebDAV 连接凭据由 Zotero 管理。
- 云盘授权与 Zotero 账号登录相互独立。
- 使用 WebDAV 前需要设置云盘密码，并在 Zotero 同步设置中填写。
- 云端数据处理适用 360AI云盘的[隐私协议](https://www.yunpan.com/index/privateagreement)。

### 反馈与支持

- [360AI云盘官网](https://www.yunpan.com/)
- [反馈页面](https://www.yunpan.com/resource/html/feedback.html)

## 开发与构建

需要 Node.js 和 `zip` 命令，在项目根目录运行：

```sh
npm run build
```

构建会生成版本为 `1.0.0` 的生产安装包 `360aicloud.xpi`。
