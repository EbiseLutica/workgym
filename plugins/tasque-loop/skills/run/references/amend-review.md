# 記録済みレビューへの追記

記録後に扱いが変わった時に読む。記録は書き換え不可。Write で `<P>/.tasque/tmp/amendments.json` に追記の配列 → 実行:

```
cd "<P>" && node $S/amend-review.mjs --run <run> --task <id> --amendments-file .tasque/tmp/amendments.json
```

- **後から却下**（implementer の異議が正しい等）: `{ "round", "index", "reject_reason" }`。`index` = そのラウンドで記録した配列の 1 始まり番号（後から足した指摘はその後ろに続く）
- **後から追加**（2ラウンド目の範囲外 minor、進行中に気づいた繰越等）: `{ "round", "finding" }`。`finding` = `{ "perspective": "要件"|"正確性"|"整合", "severity": "blocker"|"major"|"minor"|"nit", "location", "problem", "fix", "disposition": "carryover"|"rejected" }`。`rejected` には `reject_reason`

繰越と決めたものは必ず `record-review.mjs` か `amend-review.mjs` で記録。PR のレビュー欄は記録のみから作る → 記録にないものは PR に載らない。
