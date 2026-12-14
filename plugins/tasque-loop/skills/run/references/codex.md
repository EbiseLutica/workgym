# codex モードのレビュー

`reviewer.mode` = `codex` の時のみ。reviewer・plan-reviewer をサブエージェントでなく、ローカルの codex CLI で走らせる。implementer・planner は不変。

1. サブエージェントに渡すはずのプロンプトをそのまま Write で `<P>/.tasque/tmp/codex/<名前>.request.md` へ
   - 中のパスは OS ネイティブの絶対パス（Windows の `/tmp/...`・`/c/...` は codex から読めない）
   - `<名前>` は実行毎に分ける（`plan-review`、`review-T1-1-正確性` 等）
2. `cd "<P>" && node $S/codex-review.mjs --agent <reviewer|plan-reviewer> --tier <heavy|light> --request-file .tasque/tmp/codex/<名前>.request.md --out .tasque/tmp/codex/<名前>.out.md` を Bash の `run_in_background` で実行
   - 並列分は1メッセージでまとめて
   - エージェント定義はスクリプトがプロンプトに入れる
3. 終了通知を待つ（様子見・ポーリング禁止）。exit 0 → `--out` ファイルを報告ファイルとしてそのまま記録スクリプトへ（Read して書き写さない）。以降（完了の確かめ方、扱いの決定、記録）はサブエージェントと同じ

枠: plan-reviewer `heavy`。reviewer は要件・正確性 `heavy`、整合 `light`。

結果なし扱い:
- exit 2（codex 失敗・タイムアウト・空の返答）
- 記録スクリプトが形不備・未読ありと返した

やり直し = 同じコマンド再実行（codex は続きを頼めない）。未読あり → 依頼ファイルに「そのファイルを読み切る」と書き足して再実行。

codex 不可でもサブエージェントに切り替えてレビューさせない。
