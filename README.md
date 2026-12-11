# OpenMemo

班级每日备忘录系统，支持多班级、权限管理与值日考勤。

## 本地开发

```bash
npm ci
npm run dev
```

## 构建与运行

```bash
npm run build
npm start
```

默认监听 `http://localhost:3000`。运行时数据保存在 `server/data/`，也可以通过
`OPENMEMO_DATA_DIR` 指定其他目录。

## 本地烟雾测试

```bash
npm test
```

测试会启动一个临时服务实例并检查健康接口与状态接口。

## 测试构建

每次提交都会触发 `Build Test OpenMemo` 工作流，构建并上传测试包：

- `openmemo-<version>+test.<short-sha>.tar.gz`
- `openmemo-<version>+test.<short-sha>.zip`
- `SHA256SUMS.txt`

测试构建只作为 Actions Artifact 保留 14 天，不会创建 GitHub Release。

## Docker

```bash
docker build -t openmemo .
docker run -d --name openmemo \
  -p 3000:3000 \
  -v openmemo-data:/app/server/data \
  openmemo
```

## 发布

推送 `v*` 标签（例如 `v1.0.0`）会触发 Release 工作流：

- 运行前端构建与烟雾测试
- 使用 git-cliff 按 Conventional Commits 生成中文更新日志
- 生成 `tar.gz` / `zip` 发布包和 `SHA256SUMS.txt`
- 创建 GitHub Release，并将更新日志作为 Release 说明
- 构建并推送多架构 Docker 镜像到 GHCR
