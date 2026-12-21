// Pico test rig - validates: SPI0 bus (LCD+SD shared), KY-040 encoder ISR,
// SD log write, backlight control. Standalone smoke test - NOT the RSVP app.
// Mirrors pinmap.yaml. LCD simulated by ILI9341 (same 240x320 SPI class).
// Serial1 = UART0 (GP0/GP1): emulator-visible serial (rp2040js prints UART0).

#include <SPI.h>
#include <SD.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>

#define TFT_SCK   18
#define TFT_MOSI  19
#define TFT_MISO  16
#define TFT_CS    27
#define TFT_DC    26
#define TFT_RST    4
#define TFT_BL     6
#define SD_CS      5
#define ENC_A      2
#define ENC_B      3
#define ENC_SW    13

Adafruit_ILI9341 tft = Adafruit_ILI9341(&SPI, TFT_CS, TFT_DC, TFT_RST);

volatile int32_t encRaw = 0;
volatile uint8_t lastAB = 0;
const int8_t encTable[16] = {0, 1, -1, 0, -1, 0, 0, 1, 1, 0, 0, -1, 0, -1, 1, 0};

bool sdReady = false;
int32_t lastShownVal = 0x7FFFFFFF;
uint32_t btnCount = 0;
bool lastBtnState = HIGH;
uint32_t lastDebounceMs = 0;

void encoderISR() {
  uint8_t ab = (digitalRead(ENC_A) << 1) | digitalRead(ENC_B);
  encRaw += encTable[(lastAB << 2) | ab];
  lastAB = ab;
}

// emulator-only log channel (UART0 GP0/GP1); no-op on real hardware
#ifdef SIM_LOG_ENABLED
#define SIM_LOG(s) do { Serial1.begin(115200); Serial1.println(s); } while (0)
#else
#define SIM_LOG(s) do {} while (0)
#endif

void drawValue(int32_t val) {
  tft.fillRect(10, 90, 300, 40, ILI9341_BLACK);
  tft.setCursor(10, 95);
  tft.setTextColor(ILI9341_CYAN);
  tft.setTextSize(3);
  tft.print("VAL: ");
  tft.println(val);
}

void setup() {
  Serial.begin(115200);
  SIM_LOG("[rig] boot");

  pinMode(TFT_CS, OUTPUT);
  digitalWrite(TFT_CS, HIGH);
  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);

  pinMode(TFT_BL, OUTPUT);
  digitalWrite(TFT_BL, HIGH);

  pinMode(ENC_A, INPUT_PULLUP);
  pinMode(ENC_B, INPUT_PULLUP);
  pinMode(ENC_SW, INPUT_PULLUP);
  lastAB = (digitalRead(ENC_A) << 1) | digitalRead(ENC_B);
  attachInterrupt(digitalPinToInterrupt(ENC_A), encoderISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(ENC_B), encoderISR, CHANGE);

  SPI.setRX(TFT_MISO);
  SPI.setSCK(TFT_SCK);
  SPI.setTX(TFT_MOSI);
  SPI.begin();

  sdReady = SD.begin(SD_CS);
  SIM_LOG(sdReady ? "[rig] sd=ok" : "[rig] sd=fail");

  tft.begin();
  tft.setRotation(1);
  tft.fillScreen(ILI9341_BLACK);

  tft.setTextColor(ILI9341_WHITE);
  tft.setTextSize(2);
  tft.setCursor(10, 15);
  tft.println("Pico System Ready");
  SIM_LOG("[rig] tft=ready");

  tft.setCursor(10, 45);
  tft.setTextColor(sdReady ? ILI9341_GREEN : ILI9341_RED);
  tft.println(sdReady ? "SD: OK" : "SD: NOT FOUND");
}

void loop() {
  int32_t val = encRaw / 4;
  if (val != lastShownVal) {
    lastShownVal = val;
    drawValue(val);
    SIM_LOG(String("[rig] val=") + val);
  }

  bool btn = digitalRead(ENC_SW);
  if (btn != lastBtnState && (millis() - lastDebounceMs) > 30) {
    lastDebounceMs = millis();
    lastBtnState = btn;
    if (btn == LOW) {
      btnCount++;
      SIM_LOG(String("[rig] press=") + btnCount + " val=" + val);
      tft.fillRect(10, 150, 220, 30, ILI9341_BLACK);
      tft.setCursor(10, 155);
      tft.setTextColor(ILI9341_YELLOW);
      tft.setTextSize(2);
      tft.print("Press #");
      tft.print(btnCount);

      if (sdReady) {
        File f = SD.open("/log.txt", FILE_WRITE);
        if (f) {
          f.print("Press "); f.print(btnCount);
          f.print(", Val="); f.println(val);
          f.close();
        }
      }
    }
  }
}
