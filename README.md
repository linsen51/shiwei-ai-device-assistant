# 识维 · AI 设备助手

识维通过设备照片、普通话语音或文字提问，帮助用户识别日常设备，读取可见面板文字，查找对应的操作步骤和资料来源。也可以独立提取图片文字并使用标准原文测量字符准确率。

[在线原型](https://shiwei-device-demo.linsen666999.chatgpt.site/) · [开发进度与验证](https://shiwei-device-demo.linsen666999.chatgpt.site/progress)

## 运行方式

在仓库目录下使用 Python 3 执行以下命令。

```text
python server.py --open
```

Windows 也可以运行 `启动识维.cmd`，根据启动窗口中的本地地址打开网页。内置视觉检测、语音转写、图片 OCR 和常见操作说明可以在本机使用。详细操作见 [使用说明](使用说明.md)。

## 已实现功能

- 智能识别入口先判断设备类别，再结合对应的定位模型提供建议。可以核对候选类别、保留照片和问题进入设备助手，或将文档照片转到 OCR。
- 遥控器、打印机、洗衣机、路由器及显示器的照片检测和类别核对。
- 普通话语音转文字及 27 项常见设备操作查询。
- 四种遥控器面板布局的按键文字与操作说明匹配。
- 从设备面板照片读取 LOAD PAPER、4C、NO SIGNAL 等已收录提示，匹配对应厂商操作资料。
- 独立图片 OCR，支持文字区域标注、复制、TXT 导出和原文评分。
- 训练图片标注和 YOLO 数据集导出，支持将智能识别中的自有实拍照片直接带入标注工具。

## 技术实现

微调 YOLOv8n 在照片中定位设备，类别模型辅助判断。公开的 Zipformer 负责普通话语音转写，公开的 PP-OCRv4 负责面板按键和普通图片文字识别，页面问答逻辑匹配相应的厂商操作资料。ONNX Runtime Web 提供浏览器本地推理。

## 版本及测试

- 12 月 13 日，打印机面板识别原型上线。
- 12 月 15 日，五类设备扩训，新增 500 张标注实拍训练图。
- 12 月 18 日，完成普通话语音转写、操作问答及遥控器按键匹配。
- 12 月 21 日，增加独立图片文字识别及字符准确率测试，本地分享版已通过回归测试。
- 12 月 22 日，完成智能设备识别、多模态问题传递、面板提示匹配和照片转训练标注，并进行独立验证及真实浏览器流程测试。

识别效果及当前改进方向见 [模型测试记录](docs/validation.md)。

## 源码结构

- `dist/` 网页、浏览器推理逻辑、模型文件及操作资料。
- `server.py` 使用 Python 标准库启动本地服务。
- `train_yolo.py` 合并标注数据、训练并导出设备检测模型。
- `train_operations.py` 训练离线操作问题分类器。

## 模型和素材来源

设备检测基于 [Ultralytics YOLOv8](https://docs.ultralytics.com/models/yolov8/)。训练照片源于 [Open Images](https://storage.googleapis.com/openimages/web/index.html) 和 [Wikimedia Commons](https://commons.wikimedia.org/wiki/Category:Wi-Fi_routers_and_access_points)。具体实拍例图的出处由页面提供。 [Ultralytics 许可说明](https://www.ultralytics.com/license)

语音和文字模型分别使用公开的 Zipformer 和 PP-OCRv4，相关许可及来源随模型附在 `dist/speech-model/NOTICE.txt`、`dist/remote-ocr/NOTICE.txt` 和 `dist/remote-ocr/LICENSE.txt` 中。浏览器推理运行库的许可见 `dist/ort/LICENSE.txt`。第三方模型和资料分别适用各自的许可条款。
