# PR 作成と本文

5 の verify pr 合格後に読む。

1. 本文のうちレビュー欄以外を Write で `<P>/.tasque/tmp/pr-draft.md` へ。リポジトリに PR テンプレートあれば沿う
2. `cd "<P>" && node $S/render-pr-body.mjs --run <run> --body-file .tasque/tmp/pr-draft.md` → 記録から作ったレビュー欄を末尾に追加、完成本文のパスが stdout
   - exit 1 = レビュー記録の欠け → 抜けたレビュー・記録を済ませて再実行。レビュー欄を自分で書いて回避しない（繰越・却下の抜けを防ぐため）
3. `git push -u origin HEAD` → `gh pr create --base <base> --title <タイトル> --body-file <2 のパス>`。`gh`・remote 不可 → コミットまでで止めて報告
4. セッションの指示に PR の帰属表記の指定あれば従う

## pr-draft.md の中身

- 要件の要約（issue なら `Closes #<番号>`）
- 読む順序: タスク順にコミットと `title`・`goal`
- 人間が決めたこと: `uncertain` の決定、エスカレーション回答（原文のまま）、人間が許した例外（verify pr 結果の `amendments`）を種類・パス毎に
- verify pr の結果（全体テスト、サイズ、`diff.deleted` の削除ファイル）
- 検証していないこと（必須）: アプリ起動での動作確認、テストなしタスクの振る舞い、`test_cmd` 未設定で走らせていない全体テスト等。具体的に。該当なし → 「なし」。`base_behind` の内容（5 の手順2）もここ。`accept_red` の追補で進めたタスクは、実装前に Red を確認できていないこと（`edit_test` も併せたなら直したテストの Red も）をタスク毎に。テンプレートに該当欄なければ足す
- レビュー欄は書かない（`render-pr-body.mjs` が追加。テンプレートにレビュー欄あれば「末尾を参照」）
