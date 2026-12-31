// 배터리 지킴이 '예비 말벗': 폰 안에서 도는 작은 언어 모델 실행기 (llama.cpp 사용, MIT)
// 표준 입력 한 줄씩 명령을 받는다 (줄바꿈은 \n 두 글자로 바꿔 보낸다):
//   SYS <말>   : 시스템 말 정하고 대화 비우기
//   USER <말>  : 답을 만들어 조각마다 바로 출력, 끝나면 "\n<<END>>\n"
//   RESET      : 대화 비우기
//   QUIT
// 모델을 다 읽으면 "<<READY>>" 를 한 줄로 출력한다.
#include "llama.h"
#include <clocale>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

static void batch_set_tokens(llama_batch_ext * batch, const llama_token * tokens, int32_t n_tokens, llama_pos pos_0) {
    llama_batch_ext_clear(batch);
    for (int32_t i = 0; i < n_tokens; ++i) {
        const int32_t idx = llama_batch_ext_add_token(batch, 0, tokens[i]);
        const llama_pos pos = pos_0 + i;
        llama_batch_ext_set_pos(batch, idx, &pos);
    }
    llama_batch_ext_set_output_logits(batch, n_tokens - 1, true);
}

static std::string unesc(const std::string & s) {
    std::string o; o.reserve(s.size());
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '\\' && i + 1 < s.size()) { char n = s[i + 1]; if (n == 'n') { o += '\n'; i++; continue; } if (n == '\\') { o += '\\'; i++; continue; } }
        o += s[i];
    }
    return o;
}

struct Msg { std::string role, text; };

int main(int argc, char ** argv) {
    std::setlocale(LC_NUMERIC, "C");
    std::string model_path; int n_ctx = 2048, threads = 4, max_new = 160;
    for (int i = 1; i + 1 < argc; i += 2) {
        if (!strcmp(argv[i], "-m")) model_path = argv[i + 1];
        else if (!strcmp(argv[i], "-c")) n_ctx = atoi(argv[i + 1]);
        else if (!strcmp(argv[i], "-t")) threads = atoi(argv[i + 1]);
        else if (!strcmp(argv[i], "-n")) max_new = atoi(argv[i + 1]);
    }
    if (model_path.empty()) { fprintf(stderr, "usage: -m model.gguf [-c 2048] [-t 4] [-n 160]\n"); return 2; }
    llama_log_set([](enum ggml_log_level level, const char * text, void *) { if (level >= GGML_LOG_LEVEL_ERROR) fprintf(stderr, "%s", text); }, nullptr);
    llama_backend_init();
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = 0;
    llama_model * model = llama_model_load_from_file(model_path.c_str(), mp);
    if (!model) { fprintf(stderr, "ERR load\n"); printf("<<ERROR load>>\n"); fflush(stdout); return 1; }
    const llama_vocab * vocab = llama_model_get_vocab(model);
    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = n_ctx; cp.n_batch = 512; cp.n_threads = threads; cp.n_threads_batch = threads;
    llama_context * ctx = llama_init_from_model(model, cp);
    if (!ctx) { printf("<<ERROR ctx>>\n"); fflush(stdout); return 1; }
    llama_sampler * smpl = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(smpl, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(smpl, llama_sampler_init_penalties(llama_vocab_n_tokens(vocab), 64, 1.15f, 0.0f, 0.0f));
    llama_sampler_chain_add(smpl, llama_sampler_init_min_p(0.08f, 1));
    llama_sampler_chain_add(smpl, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(smpl, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    llama_batch_ext * batch = llama_batch_ext_init(ctx);
    const char * tmpl = llama_model_chat_template(model, nullptr);

    std::vector<Msg> msgs; std::string sys;
    int prev_len = 0;

    auto format = [&](bool add_ass) -> std::string {
        std::vector<llama_chat_message> cm;
        if (!sys.empty()) cm.push_back({"system", sys.c_str()});
        for (auto & m : msgs) cm.push_back({m.role.c_str(), m.text.c_str()});
        std::vector<char> buf(8192);
        int n = llama_chat_apply_template(tmpl, cm.data(), cm.size(), add_ass, buf.data(), buf.size());
        if (n > (int) buf.size()) { buf.resize(n); n = llama_chat_apply_template(tmpl, cm.data(), cm.size(), add_ass, buf.data(), buf.size()); }
        if (n < 0) return std::string();
        return std::string(buf.data(), n);
    };
    auto reset = [&]() { llama_memory_clear(llama_get_memory(ctx), true); prev_len = 0; };

    auto generate = [&](const std::string & prompt, bool first) -> std::string {
        std::string out;
        int np = -llama_tokenize(vocab, prompt.c_str(), prompt.size(), NULL, 0, first, true);
        std::vector<llama_token> pt(np);
        if (llama_tokenize(vocab, prompt.c_str(), prompt.size(), pt.data(), pt.size(), first, true) < 0) return out;
        // 긴 입력은 n_batch 씩 나눠 넣는다
        int pos = llama_memory_seq_pos_max(llama_get_memory(ctx), 0) + 1;
        for (size_t off = 0; off < pt.size(); off += 512) {
            int n = (int) std::min<size_t>(512, pt.size() - off);
            batch_set_tokens(batch, pt.data() + off, n, pos);
            if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) return out;
            pos += n;
        }
        for (int i = 0; i < max_new; i++) {
            llama_token t = llama_sampler_sample(smpl, ctx, -1);
            if (llama_vocab_is_eog(vocab, t)) break;
            char b[256]; int n = llama_token_to_piece(vocab, t, b, sizeof(b), 0, false);
            if (n < 0) break;
            std::string piece(b, n);
            fwrite(piece.data(), 1, piece.size(), stdout); fflush(stdout);
            out += piece;
            int used = llama_memory_seq_pos_max(llama_get_memory(ctx), 0) + 1;
            if (used + 1 >= n_ctx) break;
            batch_set_tokens(batch, &t, 1, used);
            if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) break;
        }
        return out;
    };

    printf("<<READY>>\n"); fflush(stdout);
    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.rfind("SYS ", 0) == 0) { sys = unesc(line.substr(4)); msgs.clear(); reset(); printf("<<OK>>\n"); fflush(stdout); continue; }
        if (line == "RESET") { msgs.clear(); reset(); printf("<<OK>>\n"); fflush(stdout); continue; }
        if (line == "QUIT") break;
        if (line.rfind("USER ", 0) != 0) continue;
        msgs.push_back({"user", unesc(line.substr(5))});
        std::string full = format(true);
        // 대화가 길어지면 앞부분을 지우고 처음부터 다시 넣는다
        while ((int) full.size() / 2 > n_ctx - max_new - 64 && msgs.size() > 1) { msgs.erase(msgs.begin()); prev_len = -1; full = format(true); }
        bool first = false;
        if (prev_len <= 0 || prev_len > (int) full.size()) { reset(); first = true; }
        std::string prompt = first ? full : full.substr(prev_len);
        int used = llama_memory_seq_pos_max(llama_get_memory(ctx), 0) + 1;
        if (used + (int) prompt.size() / 2 + max_new >= n_ctx) { reset(); first = true; prompt = full; }
        std::string ans = generate(prompt, first);
        printf("\n<<END>>\n"); fflush(stdout);
        msgs.push_back({"assistant", ans});
        std::string done = format(false);
        prev_len = (int) done.size();
        // 다음 턴을 위해 메모리 상태와 템플릿 길이를 맞춘다: 메모리에 없는 마무리 토큰(예: <|im_end|>)이 있으면 다음 프롬프트에 포함된다
    }
    llama_batch_ext_free(batch); llama_sampler_free(smpl); llama_free(ctx); llama_model_free(model);
    return 0;
}
