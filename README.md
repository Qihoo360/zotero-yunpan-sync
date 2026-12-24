<h1 align="center">360AI云盘 for Zotero</h1>

<p align="center">
  <img src="cloud-drive-logo.png" alt="360AI Cloud Disk" width="320">
</p>

<p align="center">
  <strong>将文献附件存储在 360AI云盘，通过 Zotero 在多台电脑间同步。</strong><br>
  <em>Store your research attachments in 360AI Cloud Disk and sync them across computers with Zotero.</em>
</p>

---

360AI云盘 for Zotero 是面向 Zotero 桌面用户的附件存储与同步插件。用户通过浏览器完成 360AI云盘授权，插件会获取账户对应的 WebDAV 配置并写入 Zotero，之后由 Zotero 自带的文件同步功能上传和下载 PDF、图片等文献附件。

### 下载

- [下载最新稳定版](https://github.com/Qihoo360/zotero-yunpan-sync/releases/latest)
- [查看全部版本](https://github.com/Qihoo360/zotero-yunpan-sync/releases)

下载 Release 中的 `360aicloud.xpi` 文件，然后在 Zotero 中安装。

### 功能

- **文献附件云端存储**：使用 360AI云盘 WebDAV 存储个人文献库附件。
- **浏览器授权登录**：在云盘网页完成登录和授权，再返回 Zotero。
- **自动配置 WebDAV**：授权成功后获取账户对应的 WebDAV 地址和用户名，用户确认后写入 Zotero 的文件同步设置。
- **动态上传大小检查**：根据账户 WebDAV 登录信息中的 `max_file_bytes` 检查原始附件和 Zotero 上传包的大小。
- **账户信息查看**：在插件设置中查看当前账户、会员状态和存储空间，并可刷新账户信息。
- **配置快捷操作**：支持复制 WebDAV 地址和用户名，以及访问 360AI云盘官网、密码设置和反馈页面。

### 安装与使用

支持 **Zotero 7–11 桌面版**；Zotero 11 目前处于兼容性测试阶段，需要 Zotero 账号和 360AI云盘账号。

1. 从 [最新稳定版](https://github.com/Qihoo360/zotero-yunpan-sync/releases/latest) 下载 `360aicloud.xpi`。
2. 在 Zotero 中打开 **工具 → 插件**（部分版本显示为“附加组件”）。
3. 点击右上角齿轮，选择 **从文件安装插件**，选中下载的 `.xpi` 文件。
4. 打开 **设置 → 360AI云盘**，点击 **登录云盘**，在浏览器中完成授权。
5. 授权完成后返回 Zotero。如果浏览器没有自动切回，点击网页上的 **返回原应用**，并允许浏览器打开 Zotero。
6. 在自动配置提示中选择 **写入**。插件会填写 WebDAV 地址和用户名，并打开 Zotero 的文件同步设置。
7. 在文件同步区域手动填写云盘密码，确认文件同步方式为 **WebDAV**，然后验证服务器。
8. 登录 Zotero 账号并完成服务器验证后，点击 Zotero 的同步按钮开始同步。

在其他电脑上分别安装插件并完成配置，使用相同的 Zotero 账号和 360AI云盘账号即可。

如果设置页仍显示旧的 WebDAV 地址，请先点击 **退出账号**，再重新登录并在授权后选择 **写入**，让插件重新写入当前账户返回的地址。

### 同步范围

| 内容 | 负责同步的服务 |
| --- | --- |
| 文献条目、笔记等文献库数据 | Zotero 账号同步 |
| 个人文献库中的已存储附件 | 360AI云盘 WebDAV，由 Zotero 执行文件同步 |
| 群组文献库附件 | 按 Zotero 的群组文件同步规则处理 |

同步时机、进度、冲突处理与失败重试沿用 Zotero 自带的机制。仅链接到本机路径的附件不会通过 WebDAV 同步，需要先在 Zotero 中转换为已存储附件。

### 文件大小限制

- 单文件（包括 Zotero 生成的上传包）的大小上限由 WebDAV 登录信息接口返回。
- 插件读取返回数据中的 `max_file_bytes` 字段，并按字节数检查原始附件和最终上传包。
- 当接口缺少有效的 `max_file_bytes` 时，插件使用 **300 MiB** 默认上限，即 `300 × 1024 × 1024` 字节。
- 刷新账户信息失败时，插件保留当前账户最后一次有效的大小限制；重新登录时会重新获取限制。
- 超过限制时会阻止上传并保留本地文件。请压缩附件后重试；如果云端存在同名文件需要删除，请前往回收站永久删除后再操作。
- 此限制用于 360AI云盘 WebDAV 上传，不限制在 Zotero 本地保存大文件。

### 账户与密码

- 插件保存云盘 OAuth 登录状态，WebDAV 连接凭据由 Zotero 管理。
- 云盘授权与 Zotero 账号登录相互独立。
- 使用 WebDAV 前需要设置云盘密码，并在 Zotero 文件同步设置中填写。
- 云端数据处理适用 360AI云盘的[隐私协议](https://www.yunpan.com/index/privateagreement)。

### 生产环境服务

生产版本使用以下服务：

- OAuth 授权服务：`https://mcp.yunpan.com`
- 开放平台 API：`https://openapi.eyun.360.cn/intf.php`
- WebDAV 服务：`https://openapi.eyun.360.cn/dav`

登录后，插件以账户信息接口返回的 `webdav_url` 为准写入 Zotero；因此实际显示的 WebDAV 地址可能随账户或服务端配置变化。

### 反馈与支持

- [360AI云盘官网](https://www.yunpan.com/)
- [密码设置](https://i.360.cn/profile/chuserpwd)
- [反馈页面](https://www.yunpan.com/resource/html/feedback.html)
- [加入群聊反馈问题](https://www.yunpan.com/v2/ai/joinus)
- [提交 GitHub Issue](https://github.com/Qihoo360/zotero-yunpan-sync/issues)

### 开发与构建

需要 Node.js 和 `zip` 命令。在项目根目录运行：

```sh
npm run build
```

构建脚本会生成生产环境安装包 `360aicloud.xpi`。
