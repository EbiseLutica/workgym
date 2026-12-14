# 停止とエスカレーション

implementer が `停止` を返したときに読む。4-2 に限らず、4-3・4-4 の修正中の `停止` も同じ扱い。

## 停止の種類

- **reviewer の指摘への異議**（「この指摘は誤り」など）: escalate しない。メインがコードを読んで判断
  - 異議が正しい → その指摘を却下し、`amend-review.mjs` で理由つき記録（`references/amend-review.md`）
  - 誤り → 根拠を添えて直させ直す。修正回数に数える
- **verify の結果への異議**（「テストが誤り」「検査が誤り」など）: メインは却下不可（合否は verify だけで決める）→ 下のエスカレーション
- **契約で決められない点**（要件の解釈、`deny` に当たるファイルの変更、宣言のない削除が必要、など）→ 下のエスカレーション。`allow` 外の変更が要るだけなら implementer は止まらず進むので、エスカレーションにならない

どれでも、post の修正回数とレビューのラウンド数は引き継ぎ、止まった段階から続ける。

## エスカレーション（4-5）

1. `escalate.mjs` で記録。implementer の文章はシェルに通さない（バッククォート・`$` が展開されうる）。Write で質問を `<P>/.tasque/tmp/escalation-q.txt`、補足を `<P>/.tasque/tmp/escalation-context.txt` に書き、ファイルで渡す
   ```
   cd "<P>" && node $S/escalate.mjs --run <run> --task <id> --q-file .tasque/tmp/escalation-q.txt --context-file .tasque/tmp/escalation-context.txt
   ```
2. 質問をそのまま人間に見せ、回答を待つ。勝手に解釈して進めない
3. 回答の原文を Write で `<P>/.tasque/tmp/answer.txt` に書き、`cd "<P>" && node $S/answer.mjs --run <run> --task <id> --answer-file .tasque/tmp/answer.txt` で記録
4. 回答が例外を許すもの（下の「人間が許す例外」）なら、追補を記録
5. 回答をそのまま implementer に渡し、止まった段階から続ける（post の修正回数・レビューのラウンド数は引き継ぐ）
   - 追補を記録したなら、許されたパスと種類も1つずつ渡す
   - `allow` を広げるだけの回答は契約の変更でない → 追補なしで続ける（外れた変更は post が記録）
   - 承認済みの契約は書き換えない
6. 例外で収まらない回答（タスクの分け方や `goal` を変える、など）→ このランでは進めず止める

## 人間が許す例外

承認後、人間が回答で次を許したら、契約の追補として記録。1件 = 1パス。許されたパスだけ開ける。

- `delete`: 追跡済みファイルの削除。消すのは post（4-3）。メインも implementer も自分で消さない
- `edit_denied`: `deny` に一致するファイルの編集
- `edit_test`: 受け入れテストの編集。implementer が直す

回答に範囲の明示がなければ（「テストは直していい」など）、どのパスか聞き直す。範囲を広げて解釈しない。

記録は `answer.mjs` の後。追補は、そのタスクで最後に回答したエスカレーションに紐づく。

```
cd "<P>" && node $S/amend-contract.mjs --run <run> --task <id> --kind <delete|edit_denied|edit_test> --path <パス>
```

exit 1 → 理由（追跡済みでない、`deny` に一致しない、など）を人間に見せ、パスを確かめ直す。

パスは `<P>` 相対、git やテストの一覧に載る名前のまま。

開けないもの:
- 保護パス（`.git`・`.claude`・`CLAUDE.md`・`.tasque/`・`tasque.config.json`・`.gitignore`）は追補でも不可。人間が変えたいと言ったら、ランの外で人間が直すよう伝えて止まる
- git に無視されるファイルは追補の対象外（履歴なし、取り返し不可）。implementer に触らせない。人間が回答で指示したときだけメインが変える。変える前に対象パスと内容を人間に示して確かめる。変えたことは PR 本文の「人間が決めたこと」に書く

ラン中に `tasque.config.json` を書き換えない（`read_outside` などはガードと検査の前提）。プロジェクト外を読ませる必要があれば、人間に `read_outside` への追加を頼んで止まる。
