<script setup>
import MarkdownIt from "markdown-it";
import { computed } from "vue";

const props = defineProps({ source: { type: String, required: true } });

/**
 * html: false なので生の HTML はエスケープされ、javascript: などのリンクも markdown-it が弾くため、出力は v-html に渡せる。
 * 画像は、ページを開いただけで外部の URL を読みに行くので描画しない。
 * breaks は、Markdown を使わずに改行で区切った文章を、そのままの行で見せるため。
 */
const markdown = new MarkdownIt({ html: false, breaks: true }).disable("image");

const rendered = computed(() => markdown.render(props.source));
</script>

<template>
  <div class="tv-markdown" v-html="rendered"></div>
</template>
