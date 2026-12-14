# 記録済みレビューへの追記

レビューを記録した後に扱いが変わったとき読む。記録は書き換え不可。Write で `<P>/.tasque/tmp/amendments.json` に追記の配列を書き、実行:

```
cd "<P>" && node $S/amend-review.mjs --run <run> --task <id> --amendments-file .tasque/tmp/amendments.json
```

- **後から却下**（implementer の異議が正しかった、など）: `{ "round", "index", "reject_reason" }`。`index` = そのラウンドで記録した配列の 1 始まりの番号（後から足した指摘はその後ろに続く）
- **後から足す**（2ラウンド目に出た範囲外の minor、進行中に気づいて繰り越す問題、など）: `{ "round", "finding" }`。`finding` = `{ "perspective": "要件"|"正確性"|"整合", "severity": "blocker"|"major"|"minor"|"nit", "location", "problem", "fix", "disposition": "carryover"|"rejected" }`。`rejected` には `reject_reason`

繰り越すと決めたものは、必ず `record-review.mjs` か `amend-review.mjs` で記録。PR のレビュー欄は記録だけから作る → 記録にないものは PR に載らない。
