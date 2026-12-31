# 예비 말벗 실행기 (libmalbeot.so)

폰 안에서 작은 언어 모델을 돌리는 실행 파일. 앱 안 `lib/arm64-v8a/libmalbeot.so` 로 들어가며, 이름만 .so이고 실제로는 정적 링크된 실행 파일이다.

- 엔진: llama.cpp (MIT, LICENSE-llama.cpp), 버전은 VERSION.txt
- 컴파일러: zig cc (PyPI `ziglang`), 대상 aarch64-linux-musl, -mcpu=cortex_a55 (dotprod, fp16)
- 만드는 법:
  1. `git clone --depth 1 --branch <VERSION.txt의 태그> https://github.com/ggml-org/llama.cpp src`
  2. `cmake -S src -B buildz -G Ninja -DCMAKE_TOOLCHAIN_FILE=tcz.cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_CPU_ARM_ARCH= -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_COMMON=OFF -DLLAMA_OPENSSL=OFF`
  3. `cmake --build buildz`
  4. `zcxx -O2 -std=c++17 -static -s -Isrc/include -Isrc/ggml/include malbeot.cpp buildz/src/libllama.a buildz/ggml/src/libggml.a buildz/ggml/src/libggml-cpu.a buildz/ggml/src/libggml-base.a buildz/vendor/hash/libvendor-hash.a buildz/vendor/wuffs/libvendor-wuffs.a -lpthread -o libmalbeot.so`
- 모델: Qwen2.5 Instruct GGUF (Apache 2.0), 앱에서 와이파이로 따로 받음. APK에는 없음.
- 시험: qemu-aarch64 로 임의 가중치 작은 모델을 돌려 명령(SYS/USER/RESET/QUIT)과 <<READY>>/<<END>> 표시가 맞는지 확인함. 실제 폰 속도는 아직 재 보지 못함.
