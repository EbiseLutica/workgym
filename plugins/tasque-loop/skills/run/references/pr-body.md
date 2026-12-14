# PR の作り方と本文

5 の verify pr を通った後に読む。

1. 本文のうちレビュー欄を除いた部分を Write で `<P>/.tasque/tmp/pr-draft.md` に書く。対象リポジトリに PR テンプレートがあれば、それに沿う
2. `cd "<P>" && node $S/render-pr-body.mjs --run <run> --body-file .tasque/tmp/pr-draft.md` を実行。記録から作ったレビュー欄が末尾に足され、完成した本文のパスが標準出力に出る
   - exit 1 = レビューの記録が欠けている → 抜けたレビュー・記録を済ませてやり直す。レビュー欄を自分で書いて回避しない
3. `git push -u origin HEAD` → `gh pr create --base <base> --title <タイトル> --body-file <2 のパス>`。`gh` や remote が使えなければ、コミットまでで止めてそう報告
4. セッションの指示に PR の帰属表記の指定があれば従う

## pr-draft.md に入れるもの

- 要件の要約（issue なら `Closes #<番号>`）
- 読む順序: タスク順にコミットと `title`・`goal`
- 人間が決めたこと: `uncertain` の決定、エスカレーションへの回答（原文のまま）。人間が許した例外（verify pr の結果の `amendments`）を種類・パスごとに
- verify pr の結果（全体テスト、サイズ、`diff.deleted` の削除したファイル）
- 検証していないこと（必須）: アプリを起動しての動作確認、テストを書かなかったタスクの振る舞い、`test_cmd` 未設定で走らせていない全体テストなど。具体的に書く。該当なしなら「なし」。`base_behind` の内容（5 の手順2）もここ。テンプレートに該当欄がなければ足す
- レビュー欄は書かない（`render-pr-body.mjs` が末尾に足す。テンプレートにレビュー欄があれば「末尾を参照」と書く）
