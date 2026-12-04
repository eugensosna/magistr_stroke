#!/bin/sh
# Тестові відеокліпи нерухомої кисті для вимірювання швидкодії та стабільності Hand Landmarker.
# Вихідне зображення — офіційний приклад MediaPipe (woman_hands.jpg); освітлення і шум сенсора моделюються ffmpeg.
# Використання: ./make_clips.sh <каталог>
set -eu
D=$1; mkdir -p "$D"
[ -f "$D/woman_hands.jpg" ] || curl -sSo "$D/woman_hands.jpg" https://storage.googleapis.com/mediapipe-tasks/hand_landmarker/woman_hands.jpg
[ -f "$D/hand_landmarker.task" ] || curl -sSo "$D/hand_landmarker.task" https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
BASE="scale=1024:1536,crop=1024:720:0:740,pad=1280:720:256:0:black,format=yuv420p"
clip() { # назва, перетворення яскравості, СКВ шуму
  ffmpeg -y -loglevel error -loop 1 -framerate 30 -i "$D/woman_hands.jpg" -t 10 \
    -vf "$BASE,$2,noise=c0s=$3:c0f=t" -c:v mjpeg -q:v 2 -pix_fmt yuvj420p "$D/$1.mjpeg"
}
# один рівень шуму, різна яскравість: 100, 70, 50 і 35 % вихідної, та бічне освітлення (15 % ліворуч … 115 % праворуч)
clip y100 "null" 8
clip y70 "lutyuv=y='16+(val-16)*0.70'" 8
clip y50 "lutyuv=y='16+(val-16)*0.50'" 8
clip y35 "lutyuv=y='16+(val-16)*0.35'" 8
clip side "geq=lum='16+(lum(X,Y)-16)*(0.15+1.0*X/W)':cb='cb(X,Y)':cr='cr(X,Y)'" 8
