<script module lang="ts">
  export type IconName = 'star' | 'star-filled' | 'pencil' | 'eye' | 'eye-off' | 'note';
</script>

<script lang="ts">
  // Rein dekorativ (aria-hidden): der umgebende Button trägt title und aria-label.
  let {
    name,
    title,
    size = 14
  }: {
    name: IconName;
    title?: string;
    size?: number;
  } = $props();
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  aria-hidden="true"
  focusable="false"
>
  {#if title}
    <title>{title}</title>
  {/if}
  {#if name === 'star'}
    <path
      d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.8z"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linejoin="round"
    />
  {:else if name === 'star-filled'}
    <path
      d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.8z"
      fill="currentColor"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linejoin="round"
    />
  {:else if name === 'pencil'}
    <path
      d="M11.2 2.4a1.42 1.42 0 0 1 2 2L5.4 12.2l-3.2 1.2 1.2-3.2 7.8-7.8z"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M9.7 3.9l2 2"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
    />
  {:else if name === 'eye'}
    <path
      d="M1.3 8C3.2 5.4 5.5 4.2 8 4.2s4.8 1.2 6.7 3.8c-1.9 2.6-4.2 3.8-6.7 3.8S3.2 10.6 1.3 8Z"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle cx="8" cy="8" r="2.1" stroke="currentColor" stroke-width="1.4" />
  {:else if name === 'eye-off'}
    <path
      d="M6.6 4.4C7.1 4.3 7.5 4.2 8 4.2c2.5 0 4.8 1.2 6.7 3.8-.6.8-1.3 1.5-2 2.1"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M10.7 11.2C9.9 11.6 9 11.8 8 11.8c-2.5 0-4.8-1.2-6.7-3.8.8-1.1 1.7-1.9 2.7-2.6"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M6.5 6.5a2.1 2.1 0 0 0 3 3"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
    />
    <path
      d="M2 2l12 12"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
    />
  {:else if name === 'note'}
    <path
      d="M3 2.5h10a.5.5 0 0 1 .5.5v7.5L10.5 13.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linejoin="round"
    />
    <path
      d="M10.5 13.5v-3h3"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linejoin="round"
    />
    <path
      d="M5 6h6M5 8.8h4"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
    />
  {/if}
</svg>

<style>
  .icon {
    display: inline-block;
    vertical-align: -0.15em;
    flex-shrink: 0;
  }
</style>
