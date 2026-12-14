# 停止とエスカレーション

implementer の `停止` 時に読む（4-2・4-3・4-4 の修正中すべて同じ扱い）。4-1 の pre の `red` 不合格も下のエスカレーションへ（implementer 起動前。停止の種類の判定は不要）。

## 停止の種類

- **reviewer 指摘への異議**（「この指摘は誤り」等）: escalate しない。メインがコードを読んで判断
  - 異議が正しい → 指摘を却下、`amend-review.mjs` で理由つき記録（`references/amend-review.md`）
  - 誤り → 根拠を添えて直させ直す。修正回数に数える
- **verify 結果への異議**（「テストが誤り」「検査が誤り」等）: メインは却下不可（合否は verify のみで決めるため）→ 下のエスカレーション
- **契約で決められない点**（要件解釈、`deny` ファイルの変更、宣言のない削除が必要、等）→ 下のエスカレーション。`allow` 外の変更が要るだけなら implementer は止まらず進む → エスカレーション不要

いずれも post の修正回数・レビューのラウンド数は引き継ぎ、止まった段階から続ける。

## エスカレーション（4-5）

1. `escalate.mjs` で記録。implementer の文章をシェルに通さない（バッククォート・`$` が展開されうるため）。Write で質問 → `<P>/.tasque/tmp/escalation-q.txt`、補足 → `<P>/.tasque/tmp/escalation-context.txt`
   ```
   cd "<P>" && node $S/escalate.mjs --run <run> --task <id> --q-file .tasque/tmp/escalation-q.txt --context-file .tasque/tmp/escalation-context.txt
   ```
2. 質問をそのまま人間に見せ、回答を待つ。勝手に解釈して進めない
3. Write で回答原文 → `<P>/.tasque/tmp/answer.txt`、`cd "<P>" && node $S/answer.mjs --run <run> --task <id> --answer-file .tasque/tmp/answer.txt`
4. 回答が例外を許す（下記）→ 追補を記録
5. 回答をそのまま implementer に渡し、止まった段階から続行（修正回数・ラウンド数は引き継ぎ）
   - 追補あり → 許されたパスと種類を1つずつ渡す
   - `allow` を広げるだけの回答は契約変更でない → 追補なしで続行（外れた変更は post が記録）
   - 承認済み契約は書き換えない
6. 例外で収まらない回答（タスク分割・`goal` の変更等）→ このランでは進めず停止

## 人間が許す例外

承認後、人間が回答で次を許したら契約の追補として記録。1件 = 1パス、許されたパスだけ開ける。

- `delete`: 追跡済みファイルの削除。消すのは post（4-3）。メインも implementer も自分で消さない
- `edit_denied`: `deny` 一致ファイルの編集
- `edit_test`: 受け入れテストの編集。implementer が直す
- `accept_red`: pre の `red` 不合格を許す。パスなし、タスク単位（`--path` 渡さない）。回答が「このまま進める」→ これだけ。「テストを直す」→ 直すテスト毎の `edit_test` + `accept_red`（テストを直すのは implementer、実装と一緒に。直したテストの Red は未確認 → PR 本文「検証していないこと」へ）。記録後 pre 再実行 → 4-2。implementer に回答を渡す

範囲の明示がない回答（「テストは直していい」等）→ どのパスか聞き直す。範囲を広げて解釈しない。

記録は `answer.mjs` の後。追補はそのタスクで最後に回答したエスカレーションに紐づく。

```
cd "<P>" && node $S/amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test> --path <パス>
cd "<P>" && node $S/amend-contract.mjs --run <run> --task <id> --kind accept_red
```

exit 1 → 理由（追跡済みでない、`deny` 不一致等）を見せ、パスを確かめ直す。

パス = `<P>` 相対、git・テスト一覧に載る名前のまま。

開けないもの:
- 保護パス（`.git`・`.claude`・`CLAUDE.md`・`.tasque/`・`tasque.config.json`・`.gitignore`）は追補でも不可。人間が変えたい → ランの外で人間が直すよう伝えて停止
- git 無視ファイルは追補対象外（履歴なし、取り返し不可）。implementer に触らせない。人間が回答で指示した時だけメインが変える。変更前に対象パスと内容を見せて確認。変えたことは PR 本文「人間が決めたこと」へ

ラン中に `tasque.config.json` を書き換えない（`read_outside` 等はガード・検査の前提）。プロジェクト外を読ませる必要 → 人間に `read_outside` への追加を頼んで停止。
