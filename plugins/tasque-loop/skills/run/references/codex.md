# codex モードのレビュー

`reviewer.mode` が `codex` のときだけ読む。reviewer・plan-reviewer をサブエージェントで起動せず、ローカルの codex CLI で走らせる。implementer・planner は変わらない。

1. サブエージェントに渡すはずのプロンプトを、そのまま Write で `<P>/.tasque/tmp/codex/<名前>.request.md` に書く
   - 中のパスは OS ネイティブの絶対パス（Windows で `/tmp/...`・`/c/...` は codex から読めない）
   - `<名前>` は走らせるものごとに分ける（`plan-review`、`review-T1-1-正確性` など）
2. `cd "<P>" && node $S/codex-review.mjs --agent <reviewer|plan-reviewer> --tier <heavy|light> --request-file .tasque/tmp/codex/<名前>.request.md --out .tasque/tmp/codex/<名前>.out.md` を Bash の `run_in_background` で実行
   - 並列のものは1メッセージでまとめて実行
   - エージェント定義はスクリプトがプロンプトに入れる
3. 終了通知を待つ（様子見・ポーリング禁止）。exit 0 → `--out` のファイルを報告ファイルとして、そのまま記録スクリプトに渡す（Read して書き写さない）。以降（完了の確かめ方、扱いの決定、記録）はサブエージェントと同じ

枠: plan-reviewer は `heavy`。reviewer は要件・正確性が `heavy`、整合が `light`。

結果なし扱い:
- exit 2（codex の失敗・タイムアウト・空の返答）
- 記録スクリプトが、報告の形を満たさない・未読あり、と返した

やり直し = 同じコマンドを再実行（codex は続きを頼めない）。未読があれば、依頼ファイルに「そのファイルを読み切る」と書き足して再実行。

codex が使えなくても、サブエージェントに切り替えてレビューさせない。
