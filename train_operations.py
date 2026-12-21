"""Train and export the question classifiers used by Shiwei's offline operation guides."""

import argparse
import json
from pathlib import Path
import re
import unicodedata

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.svm import LinearSVC


ROOT = Path(__file__).resolve().parent
SPLITS = ("train", "validation", "test")
UNKNOWN = "unknown"
ROUTE_TERMS = {
    "remote": "遥控器|空调|冷气",
    "printer": "打印机|打印队列|缺纸",
    "washer": "洗衣机|洗衣服|洗衣筒",
    "router": "路由器|网线|光猫",
    "monitor": "显示器|外接屏|外屏",
}


def normalize(question):
    text = unicodedata.normalize("NFKC", question).lower()
    text = re.sub(r"\d{3,4}\s*[x×乘*]\s*\d{3,4}", "分辨率", text)
    return re.sub(r"[^a-z0-9\u3400-\u9fff]", "", text.replace("四c", "4c").replace("四e", "4e"))


def route_examples(corpus, route):
    rows = {
        split: [(question, label) for label, record in corpus[route].items() for question in record[split]]
        + [(question, UNKNOWN) for question in corpus["_other"][split]]
        for split in SPLITS
    }
    seen = set()
    for split in SPLITS:
        for question, _ in rows[split]:
            key = normalize(question)
            if not key or key in seen:
                raise ValueError(f"{route} has a repeated or empty {split} question: {question}")
            seen.add(key)
    for other, terms in ROUTE_TERMS.items():
        if other == route:
            continue
        for label, examples in corpus[other].items():
            if label == UNKNOWN:
                continue
            selected = [question for question in examples["train"] if re.search(terms, question)][:2]
            for question in selected:
                key = normalize(question)
                if key not in seen:
                    rows["train"].append((question, UNKNOWN))
                    seen.add(key)
    return rows


def ranked_predictions(vectorizer, classifier, rows):
    scores = classifier.decision_function(vectorizer.transform([text for text, _ in rows]))
    ranks = np.argsort(-scores, axis=1, kind="stable")
    return [
        (text, expected, str(classifier.classes_[top]), float(row[top]), float(row[top] - row[second]))
        for (text, expected), row, (top, second, *_) in zip(rows, scores, ranks)
    ]


def decide(top, confidence, lead, minimum, gap):
    return top if confidence >= minimum and lead >= gap else UNKNOWN


def calibrate(predictions):
    def utility(minimum, gap):
        decisions = [(expected, decide(top, confidence, lead, minimum, gap))
                     for _, expected, top, confidence, lead in predictions]
        correct = sum(found == expected for expected, found in decisions)
        wrong_guide = sum(found not in (expected, UNKNOWN) for expected, found in decisions)
        return correct - 2 * wrong_guide, -wrong_guide, correct, -minimum, -gap

    candidates = [(minimum, gap) for minimum in (-.8, -.7, -.6, -.5, -.4, -.3, -.2, -.1, 0)
                  for gap in (.16, .23, .3, .38, .46, .55)]
    return max(candidates, key=lambda pair: utility(*pair))


def train_route(rows):
    texts, labels = zip(*rows["train"])
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(1, 3), preprocessor=normalize, sublinear_tf=True)
    matrix = vectorizer.fit_transform(texts)
    classifier = LinearSVC(C=3, class_weight="balanced", random_state=31)
    classifier.fit(matrix, labels)
    minimum, gap = calibrate(ranked_predictions(vectorizer, classifier, rows["validation"]))
    weights = classifier.coef_.T
    features = {
        feature: [round(float(vectorizer.idf_[index]), 7), *np.round(weights[index], 7).tolist()]
        for feature, index in vectorizer.vocabulary_.items()
    }
    model = {"labels": classifier.classes_.tolist(), "bias": np.round(classifier.intercept_, 7).tolist(),
             "features": features, "minScore": minimum, "minLead": gap}
    decisions = [
        {"question": text, "expected": expected, "predicted": decide(top, confidence, lead, minimum, gap)}
        for text, expected, top, confidence, lead in ranked_predictions(vectorizer, classifier, rows["test"])
    ]
    report = {"train": len(rows["train"]), "validation": len(rows["validation"]), "test": len(decisions),
              "correct": sum(row["expected"] == row["predicted"] for row in decisions),
              "wrongGuides": sum(row["predicted"] not in (row["expected"], UNKNOWN) for row in decisions),
              "misses": [row for row in decisions if row["predicted"] != row["expected"]]}
    return model, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=ROOT / "operation_questions.json")
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / "operation-model.json")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    corpus = json.loads(args.data.read_text(encoding="utf-8"))
    guides = json.loads((ROOT / "dist" / "operations.json").read_text(encoding="utf-8"))["topics"]
    models, reports = {}, {}
    for route in ROUTE_TERMS:
        if set(corpus[route]) - {UNKNOWN} != set(guides[route]):
            raise ValueError(f"{route} training labels differ from the available guides.")
        models[route], reports[route] = train_route(route_examples(corpus, route))
    counts = {split: sum(len(record[split]) for route in corpus if route != "_other"
                         for record in corpus[route].values()) + len(corpus["_other"][split])
              for split in SPLITS}
    report = {"topics": sum(map(len, guides.values())), "authored": counts, "devices": reports}
    args.output.write_text(json.dumps(models, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if args.report:
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
