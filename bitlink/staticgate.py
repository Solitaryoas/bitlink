"""小改动的静态闸门：不启动 reviewer，先做能机器判的三件事。

动机：实测执行与审查各约 3.5 分钟，1:1 的成本在「改一行文档」这种卡上完全不划算。
静态闸门只在 `review.small_diff_lines > 0` 且 diff 行数不超过阈值时启用，
检查项都是可机器判定、且都属于「真出了问题不该放过」的那类：

1. 声明的 `files_changed` 必须与 diff 里的文件一致（少报是漏改，多报是幻觉）；
2. 至少要有一条可复核证据（含命令与退出码），否则无法证明验收标准被验证过；
3. diff 不能为空——没改动却说完成了，属于验收标准与实现不匹配。

它替代不了 reviewer：语义问题（改得对不对、是否符合验收标准的精神）它看不出来。
所以它默认关闭，并且记录 `review_mode = "static"`，事后可以按这个字段回捞复核。
"""

from bitlink import report as report_module

MODE_MODEL = "model"
MODE_STATIC = "static"


def parse_patch(patch_text):
    """返回 (改动行数, diff 涉及的文件集合)。

    只数真正的增删行：`+++` / `---` 是文件头，`@@` 是区块头，都不算改动。
    """
    lines = 0
    files = set()
    for raw in (patch_text or "").splitlines():
        if raw.startswith("+++ ") or raw.startswith("--- "):
            path = raw[4:].strip()
            if path and path != "/dev/null":
                files.add(path[2:] if path[:2] in ("a/", "b/") else path)
            continue
        if raw.startswith("+") or raw.startswith("-"):
            lines += 1
    return lines, files


def _normalize(path):
    return str(path or "").replace("\\", "/").lstrip("./")


def evaluate(report_payload, patch_text):
    """对一次「小 diff」做静态判定，返回 {verdict, reason, findings, lines, files}。"""
    # 旧产物里证据是字符串数组，先过一遍规范化，才能和 worker 用同一套判据
    report_payload = report_module.normalize_report(report_payload)
    lines, files = parse_patch(patch_text)
    findings = []

    if lines == 0:
        return {
            "verdict": "reject",
            "reason": "静态闸门：diff 为空，没有可判定的改动",
            "findings": [{"severity": "error", "message": "diff 为空"}],
            "category": "parse",
            "lines": 0,
            "files": sorted(files),
        }

    declared = {_normalize(name) for name in (report_payload.get("files_changed") or [])}
    actual = {_normalize(name) for name in files}
    missing = sorted(actual - declared)
    phantom = sorted(declared - actual)
    if missing:
        findings.append({"severity": "error", "message": f"改动文件未声明：{', '.join(missing)}"})
    if phantom:
        findings.append({"severity": "error", "message": f"声明了没改的文件：{', '.join(phantom)}"})

    if not report_module.has_verifiable_evidence(report_payload):
        findings.append(
            {"severity": "error", "message": "没有可复核证据（缺命令或退出码）"}
        )

    if findings:
        return {
            "verdict": "reject",
            "reason": "静态闸门：" + "；".join(item["message"] for item in findings),
            "findings": findings,
            "category": "criteria" if not report_module.has_verifiable_evidence(report_payload) else "execute",
            "lines": lines,
            "files": sorted(actual),
        }

    return {
        "verdict": "pass",
        "reason": f"静态闸门通过：{lines} 行改动、{len(actual)} 个文件，证据可复核",
        "findings": [],
        "category": "",
        "lines": lines,
        "files": sorted(actual),
    }


def should_gate(diff_lines, threshold):
    """threshold <= 0 表示关闭；两者都为 0 行时仍然走 reviewer。"""
    try:
        threshold = int(threshold or 0)
    except (TypeError, ValueError):
        threshold = 0
    if threshold <= 0:
        return False
    return 0 < diff_lines <= threshold
