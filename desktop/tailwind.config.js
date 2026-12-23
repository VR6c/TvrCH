const c = (v) => `rgb(var(--${v}) / <alpha-value>)`

export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: c('bg'), panel: c('panel'), sunken: c('sunken'), edge: c('edge'),
        ink: c('ink'), sub: c('sub'), mute: c('mute'),
        accent: c('accent'), hot: c('hot'), ok: c('ok')
      },
      boxShadow: {
        card: '0 1px 2px rgb(24 24 32 / 0.04), 0 0 0 1px rgb(var(--edge) / 0.4)',
        pop: '0 6px 20px rgb(24 24 32 / 0.08)'
      }
    }
  },
  plugins: []
}
