"""Train and export the YOLOv8 detector from one or more Shiwei datasets."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

CLASSES = ("printer_control_panel", "printer_input_tray", "remote_screen")
DEVICE_CLASSES = {
    "legacy": CLASSES,
    "printer": ("printer",),
    "remote": ("remote_control",),
    "washer": ("washing_machine",),
    "router": ("router",),
    "monitor": ("computer_monitor",),
    "custom": ("custom_device",),
}
SPLITS = ("train", "val")
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
IMAGE_LIMIT = 16 * 1024 * 1024
LABEL_LIMIT = 256 * 1024


def read_labels(archive, label, class_names):
    if label.file_size > LABEL_LIMIT:
        raise ValueError(f"{label.filename} 的标注过大。")
    lines = archive.read(label).decode("utf-8-sig").splitlines()
    classes = []
    for line in filter(str.strip, lines):
        fields = line.split()
        if len(fields) != 5:
            raise ValueError(f"{label.filename} 中每个框需要 5 列。")
        class_id = int(fields[0])
        x, y, width, height = map(float, fields[1:])
        if not (0 <= class_id < len(class_names) and 0 < width <= 1 and 0 < height <= 1
                and -1e-5 <= x - width / 2 <= x + width / 2 <= 1 + 1e-5
                and -1e-5 <= y - height / 2 <= y + height / 2 <= 1 + 1e-5):
            raise ValueError(f"{label.filename} 中的类别或框坐标超出范围。")
        classes.append(class_id)
    return "\n".join(lines) + "\n" if classes else "", classes


def prepare_dataset(archives, destination, class_names=CLASSES):
    for split in SPLITS:
        for folder in ("images", "labels"):
            (destination / folder / split).mkdir(parents=True)
    seen = {}
    image_counts = Counter()
    class_counts = {split: Counter() for split in SPLITS}
    for path in archives:
        with ZipFile(path) as archive:
            for image in archive.infolist():
                parts = PurePosixPath(image.filename).parts
                if len(parts) != 3 or parts[0] != "images" or parts[1] not in SPLITS:
                    continue
                name = PurePosixPath(parts[2])
                suffix = name.suffix.lower()
                if suffix not in IMAGE_SUFFIXES:
                    continue
                split = parts[1]
                if not 0 < image.file_size <= IMAGE_LIMIT:
                    raise ValueError(f"{image.filename} 的照片为空或超过 16 MB。")
                label_path = f"labels/{split}/{name.stem}.txt"
                try:
                    label = archive.getinfo(label_path)
                except KeyError:
                    raise ValueError(f"{path.name} 缺少 {label_path}。") from None
                labels, classes = read_labels(archive, label, class_names)
                data = archive.read(image)
                digest = hashlib.sha256(data).hexdigest()
                if digest in seen:
                    previous_split, previous_labels = seen[digest]
                    if previous_split != split:
                        raise ValueError(f"{path.name} 中的 {image.filename} 同时出现在训练集和验证集。")
                    if previous_labels != labels:
                        raise ValueError(f"{path.name} 中的 {image.filename} 与另一份相同照片的标注冲突。")
                    continue
                seen[digest] = (split, labels)
                (destination / "images" / split / (digest + suffix)).write_bytes(data)
                (destination / "labels" / split / (digest + ".txt")).write_text(labels, encoding="utf-8")
                image_counts[split] += 1
                class_counts[split].update(classes)
    for split in SPLITS:
        if not image_counts[split] or not class_counts[split]:
            raise ValueError(f"{split} 集需要至少一张带标注的照片，请分别准备训练集和验证集。")
        counts = ", ".join(f"{name}={class_counts[split][index]}" for index, name in enumerate(class_names))
        print(f"{split}: {image_counts[split]} 张 · {counts}")
    yaml = destination / "data.yaml"
    yaml.write_text(
        f"path: {json.dumps(destination.as_posix(), ensure_ascii=False)}\n"
        f"train: images/train\nval: images/val\nnames: {json.dumps(class_names)}\n",
        encoding="utf-8",
    )
    return yaml


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", nargs="+", type=Path, help="用识维导出的数据集 ZIP，可以传多份")
    parser.add_argument("--run-dir", type=Path, required=True, help="本次训练的输出目录，需为新目录")
    parser.add_argument("--route", choices=DEVICE_CLASSES, default="legacy", help="选择要训练的设备。单设备数据集使用类别 0")
    parser.add_argument("--weights", default="yolov8n.pt", help="YOLOv8 的初始权重，使用可信来源")
    parser.add_argument("--epochs", type=int, default=50)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--device", help="例如 0 或 cpu。省略时由 Ultralytics 自动选择")
    parser.add_argument("--size", type=int, help="输入边长。默认单设备 384，原打印机和部件数据集 640")
    args = parser.parse_args()
    if args.epochs < 1 or args.batch < 1:
        parser.error("--epochs 和 --batch 必须大于零。")
    size = args.size or (640 if args.route == "legacy" else 384)
    if size < 256 or size > 768 or size % 32:
        parser.error("--size 必须是 256 到 768 之间的 32 的倍数。")
    run_dir = args.run_dir.resolve()
    if run_dir.exists():
        parser.error("--run-dir 已存在，请指定一个新目录。")

    try:
        from ultralytics import YOLO
    except ImportError:
        parser.error("请先按使用说明安装 ultralytics 和 onnx。")

    try:
        data = prepare_dataset(args.archives, run_dir / "dataset", DEVICE_CLASSES[args.route])
    except (OSError, ValueError) as error:
        parser.error(str(error))
    model = YOLO(args.weights)
    tuning = {} if args.route == "legacy" else {
        "optimizer": "AdamW", "lr0": 0.0015, "warmup_epochs": 0, "mosaic": 0.4, "close_mosaic": 5,
    }
    model.train(
        data=str(data), imgsz=size, epochs=args.epochs, batch=args.batch,
        workers=0, device=args.device, project=str(run_dir), name="detect", **tuning,
    )
    weights = Path(model.trainer.best)
    print(f"验证报告：{weights.parents[1]}")
    exported = YOLO(str(weights)).export(
        format="onnx", imgsz=size, batch=1, opset=12, nms=False,
        dynamic=False, simplify=False, device="cpu",
    )
    print(f"在识维「模型设置 → 自训模型」中导入：{exported}")


if __name__ == "__main__":
    main()
