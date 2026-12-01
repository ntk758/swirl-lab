# ベンチマーク結果

指標: 渦の円内のPSNR(dB)。「within −0.5dB」は推定パラメータで戻した結果が正解パラメータで戻した結果から0.5dB以内に入った割合。tune=重み調整に使った写真(astronaut, coffee)、report=調整に使っていない写真(chelsea, camera)。

### legacy (2026-12-01, n=48, subset)

| group | n | within −0.5dB of truth | median truth simple | median est simple | median sec |
|---|---|---|---|---|---|
| model=exp | 12 | 0% | 31.44 | 16.70 | 5.4 |
| jpeg=none | 16 | 0% | 32.46 | 13.35 | 5.4 |
| split=tune | 24 | 0% | 26.67 | 12.00 | 5.3 |
| all | 48 | 0% | 27.90 | 13.56 | 5.3 |
| jpeg=90 | 16 | 0% | 22.99 | 13.65 | 5.3 |
| jpeg=75 | 16 | 0% | 26.83 | 13.23 | 5.5 |
| model=quad | 12 | 0% | 27.44 | 13.61 | 5.3 |
| model=lin | 12 | 0% | 22.69 | 10.73 | 5.5 |
| model=free | 12 | 0% | 27.38 | 12.20 | 5.3 |
| split=report | 24 | 0% | 29.95 | 16.16 | 5.6 |

### new-v1 (2026-12-01, n=48, subset)

| group | n | within −0.5dB of truth | median truth simple | median est simple | median sec |
|---|---|---|---|---|---|
| model=exp | 12 | 0% | 31.44 | 17.38 | 18.1 |
| jpeg=none | 16 | 0% | 32.46 | 16.31 | 18.4 |
| split=tune | 24 | 0% | 26.67 | 15.91 | 17.5 |
| all | 48 | 0% | 27.90 | 16.45 | 17.7 |
| jpeg=90 | 16 | 0% | 22.99 | 15.96 | 16.8 |
| jpeg=75 | 16 | 0% | 26.83 | 17.68 | 17.6 |
| model=quad | 12 | 0% | 27.44 | 17.89 | 17.5 |
| model=lin | 12 | 0% | 22.69 | 15.91 | 17.9 |
| model=free | 12 | 0% | 27.38 | 15.82 | 17.6 |
| split=report | 24 | 0% | 29.95 | 17.59 | 18.7 |
