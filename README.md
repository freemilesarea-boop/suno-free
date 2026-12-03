# suno-free — 수노 WAV 자동 다운로드 (스튜디오 경로)

> 곡을 공개(퍼블릭)로 바꿀 필요 없음. 로그인한 내 계정의 Create 화면에서 바로 진행.

수노에서 손으로 하던 **스튜디오 → 싱글트랙 → 익스포트 → WAV 다운로드** 클릭을
곡마다 자동으로 반복합니다. 다운로드 주소를 직접 부르지 않고 스튜디오 화면을 그대로 거칩니다.

- 받은 파일: 실행할 때 뜨는 폴더 선택 창에서 고른 폴더 (취소하면 지난번 폴더, 처음엔 `downloads/`)
  - 창 없이 바로 지정: `npm start -- --out ~/Music/suno`
- 이미 받은 곡은 `done.json` 에 기록되어 다시 받지 않음
- 실패한 곡은 `debug/` 폴더에 화면 캡처가 남음
- 곡 사이에 1~3초만 쉬고 바로 다음 곡 진행

## 준비 (처음 한 번)

필요한 것: [Node.js](https://nodejs.org) (LTS), 크롬

```bash
cd suno-free
npm install
```

```bash
cd suno-free
npm run login
```

크롬 창이 뜨면 수노에 로그인하고 창을 닫으세요. 로그인 상태가 `profile/` 폴더에 저장됩니다.

## 사용 (체크해서 받기)

```bash
cd ~/suno-free
npm start
```

1. 크롬이 수노 **Create** 화면으로 열립니다.
2. 받을 곡들 왼쪽 체크박스를 체크합니다.
3. 터미널을 클릭하고 **Enter** → 체크한 곡들을 하나씩 스튜디오로 보내서 WAV 로 받습니다.

곡 주소 목록으로 받고 싶으면 `songs.txt` 에 한 줄에 하나씩 적고 `npm start -- --file`.

## 버튼을 못 찾을 때 (처음엔 거의 반드시 한 번 맞춰야 함)

버튼 이름은 `steps.js` 에 적혀 있습니다. 실제 수노 화면 이름과 다르면 거기서 실패합니다.

정확한 이름 알아내는 방법 — 직접 한 번 클릭하면 녹화됩니다:

```bash
cd suno-free
npm run record
```

크롬 창에서 곡 하나를 열고 평소처럼 스튜디오 → 싱글트랙 → 익스포트 → 다운로드를 클릭하세요.
옆 창(Playwright Inspector)에 `getByRole('button', { name: '...' })` 같은 코드가 쌓입니다.
그 내용을 그대로 복사해서 Claude 에게 붙여주면 `steps.js` 를 맞춰 드립니다.

단계별로 멈추면서 보고 싶으면:

```bash
cd suno-free
npm run debug
```
