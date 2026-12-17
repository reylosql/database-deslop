// The logo, a proofreader's delete mark: the path of assets/logo.svg (the README's, in #C8281E) and
// assets/logo-dark.svg (in #F05248), on a 64-unit square. The site's header draws it from here, and
// app/routes/icon.tsx fails the build when assets/logo.svg no longer holds this path, so the two
// can't drift apart.
export const LOGO_VIEWBOX = '0 0 64 64';
export const LOGO_PATH =
  'M15.72 11.84Q20.66 14.53 24.8 18.29Q40.49 5.53 50.21 7.47Q56.24 8.68 57.46 14.44Q58.53 19.47 54.84 24.21Q52.63 27.05 49.79 24.84Q46.95 22.63 49.16 19.79Q50.79 17.69 50.42 15.93Q50.18 14.81 48.79 14.53Q42.38 13.25 29.75 23.52Q30.74 24.73 31.67 26.02Q38.93 36.08 38.09 45.33Q37.08 54.38 28.03 56.91Q19.66 59.24 13.17 53.75Q13.12 53.7 13.07 53.65Q6.95 48.04 9.52 38.38Q11.71 30.19 19.31 23.05Q16.07 20.23 12.28 18.16Q10.7 17.3 10.34 16.08Q9.98 14.86 10.84 13.28Q12.56 10.12 15.72 11.84ZM24.3 28.23Q18.14 33.99 16.48 40.24Q15.04 45.64 17.88 48.3Q21.44 51.27 26.1 49.97Q30.46 48.75 30.91 44.67Q31.51 38.11 25.83 30.23Q25.09 29.2 24.3 28.23Z';