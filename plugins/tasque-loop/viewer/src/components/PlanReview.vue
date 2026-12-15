<script setup>
defineProps({ review: { type: Object, default: null } });

const CHIPS = { blocker: "lu-chip--danger", major: "lu-chip--warning" };
</script>

<template>
  <section class="lu-card lu-stack lu-stack--gap-3">
    <h2 class="tv-section-title">契約レビューの指摘</h2>
    <p v-if="review === null" class="tv-dim">契約レビューの結果がない</p>
    <template v-else>
      <p v-if="review.outdated" class="tv-dim">直す前の下書きへの指摘。今の契約では直っていることがある</p>
      <p v-if="review.findings.length === 0" class="tv-dim">指摘なし</p>
      <ul v-else class="tv-findings">
        <li v-for="(f, i) in review.findings" :key="i">
          <p class="tv-finding-head">
            <span class="lu-chip" :class="CHIPS[f.severity] ?? 'lu-chip--dimmed'">{{ f.severity }}</span>
            <span class="tv-dim">{{ f.perspective }} ・ {{ f.location }}</span>
          </p>
          <p class="tv-prewrap">{{ f.problem }}</p>
          <p class="tv-prewrap tv-dim">修正案: {{ f.fix }}</p>
        </li>
      </ul>
      <div v-if="review.uncertain.length > 0">
        <h3 class="tv-label">判断が必要な点の候補</h3>
        <ul class="tv-list">
          <li v-for="(u, i) in review.uncertain" :key="i" class="tv-prewrap">{{ u.task }}: {{ u.q }}</li>
        </ul>
      </div>
    </template>
  </section>
</template>
