#include <CoreFoundation/CoreFoundation.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
extern int8_t u_charType(uint32_t c);

typedef struct TTResult {
    uint8_t *data;
    size_t len;
    int32_t status; // 0 = ok, -1 = error
} TTResult;

static TTResult *tt_make_result(int32_t status, uint8_t *data, size_t len) {
    TTResult *res = (TTResult *)malloc(sizeof(TTResult));
    if (!res) {
        free(data);
        return NULL;
    }
    res->data = data;
    res->len = len;
    res->status = status;
    return res;
}

static TTResult *tt_make_error_cstr(const char *msg) {
    size_t len = msg ? strlen(msg) : 0;
    uint8_t *buf = len > 0 ? (uint8_t *)malloc(len) : NULL;
    if (buf) {
        memcpy(buf, msg, len);
    }
    return tt_make_result(-1, buf, buf ? len : 0);
}

static TTResult *tt_result_from_cfstring(CFStringRef s) {
    if (!s) {
        return tt_make_error_cstr("Failed to generate textual output");
    }
    CFIndex cf_len = CFStringGetLength(s);
    if (cf_len == 0) {
        return tt_make_result(0, NULL, 0);
    }
    CFRange range = CFRangeMake(0, cf_len);
    CFIndex byte_len = 0;
    CFIndex converted = CFStringGetBytes(
        s, range, kCFStringEncodingUTF8, 0, false, NULL, 0, &byte_len);
    if (converted != cf_len || byte_len < 0) {
        return tt_make_error_cstr("Failed to encode UTF-8 output");
    }
    if (byte_len == 0) {
        return tt_make_result(0, NULL, 0);
    }
    uint8_t *buf = (uint8_t *)malloc((size_t)byte_len);
    if (!buf) {
        return tt_make_error_cstr("Out of memory");
    }
    CFIndex actual = 0;
    CFStringGetBytes(
        s, range, kCFStringEncodingUTF8, 0, false, buf, byte_len, &actual);
    return tt_make_result(0, buf, (size_t)actual);
}

static CFMutableStringRef tt_create_mutable_cfstring(const uint8_t *ptr, size_t len) {
    if (len == 0) {
        return CFStringCreateMutable(kCFAllocatorDefault, 0);
    }
    CFStringRef tmp = CFStringCreateWithBytes(
        kCFAllocatorDefault, ptr, (CFIndex)len, kCFStringEncodingUTF8, false);
    if (!tmp) {
        return NULL;
    }
    CFMutableStringRef mut = CFStringCreateMutableCopy(kCFAllocatorDefault, 0, tmp);
    CFRelease(tmp);
    return mut;
}

static CFStringRef tt_transform_ref(uint32_t transform_id) {
    switch (transform_id) {
        case 0: return kCFStringTransformToXMLHex;
        case 1: return kCFStringTransformToUnicodeName;
        case 2: return kCFStringTransformStripDiacritics;
        case 3: return kCFStringTransformStripCombiningMarks;
        case 4: return kCFStringTransformToLatin;
        case 5: return kCFStringTransformLatinArabic;
        case 6: return kCFStringTransformLatinCyrillic;
        case 7: return kCFStringTransformLatinGreek;
        case 8: return kCFStringTransformLatinHangul;
        case 9: return kCFStringTransformLatinHebrew;
        case 10: return kCFStringTransformLatinHiragana;
        case 11: return kCFStringTransformLatinKatakana;
        case 12: return kCFStringTransformLatinThai;
        case 13: return kCFStringTransformHiraganaKatakana;
        case 14: return kCFStringTransformMandarinLatin;
        case 15: return kCFStringTransformFullwidthHalfwidth;
        default: return NULL;
    }
}

uint64_t tt_cf_apply_transform(const uint8_t *ptr, size_t len, uint32_t transform_id, bool reverse) {
    CFStringRef tr = tt_transform_ref(transform_id);
    if (!tr) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Failed to generate textual output");
    }
    CFMutableStringRef mut = tt_create_mutable_cfstring(ptr, len);
    if (!mut) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Invalid UTF-8 input");
    }
    CFStringTransform(mut, NULL, tr, reverse ? true : false);
    TTResult *res = tt_result_from_cfstring(mut);
    CFRelease(mut);
    return (uint64_t)(uintptr_t)res;
}

// mode: 0 = uppercase, 1 = lowercase, 2 = NFC normalize
uint64_t tt_cf_case(const uint8_t *ptr, size_t len, uint32_t mode) {
    CFMutableStringRef mut = tt_create_mutable_cfstring(ptr, len);
    if (!mut) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Invalid UTF-8 input");
    }
    if (mode == 0) {
        CFStringUppercase(mut, NULL);
    } else if (mode == 1) {
        CFStringLowercase(mut, NULL);
    } else if (mode == 2) {
        CFStringNormalize(mut, kCFStringNormalizationFormC);
    }
    TTResult *res = tt_result_from_cfstring(mut);
    CFRelease(mut);
    return (uint64_t)(uintptr_t)res;
}

uint64_t tt_cf_xml(const uint8_t *ptr, size_t len, bool unescape) {
    CFStringRef src = len == 0
        ? CFSTR("")
        : CFStringCreateWithBytes(
              kCFAllocatorDefault, ptr, (CFIndex)len, kCFStringEncodingUTF8, false);
    if (!src) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Invalid UTF-8 input");
    }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CFStringRef out = unescape
        ? CFXMLCreateStringByUnescapingEntities(kCFAllocatorDefault, src, NULL)
        : CFXMLCreateStringByEscapingEntities(kCFAllocatorDefault, src, NULL);
#pragma clang diagnostic pop
    if (len != 0) {
        CFRelease(src);
    }
    if (!out) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Failed to generate textual output");
    }
    TTResult *res = tt_result_from_cfstring(out);
    CFRelease(out);
    return (uint64_t)(uintptr_t)res;
}

bool tt_icu_is_letter_or_number(uint32_t cp) {
    int8_t cat = u_charType(cp);
    // ICU UCharCategory: Lu=1, Ll=2, Lt=3, Lm=4, Lo=5, Nd=9, Nl=10, No=11
    return (cat >= 1 && cat <= 5) || (cat >= 9 && cat <= 11);
}

static bool write_all_fd(int fd, const uint8_t *buf, size_t len) {
    size_t written = 0;
    while (written < len) {
        ssize_t n = write(fd, buf + written, len - written);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        written += (size_t)n;
    }
    return true;
}

static TTResult *read_all_file(const char *path, int32_t status) {
    int fd = open(path, O_RDONLY);
    if (fd < 0) {
        return tt_make_error_cstr("Could not read process output");
    }
    struct stat st;
    if (fstat(fd, &st) != 0) {
        close(fd);
        return tt_make_error_cstr("Could not stat process output");
    }
    size_t size = st.st_size > 0 ? (size_t)st.st_size : 0;
    if (size == 0) {
        close(fd);
        return tt_make_result(status, NULL, 0);
    }
    uint8_t *buf = (uint8_t *)malloc(size);
    if (!buf) {
        close(fd);
        return tt_make_error_cstr("Out of memory");
    }
    size_t pos = 0;
    while (pos < size) {
        ssize_t n = read(fd, buf + pos, size - pos);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(buf);
            close(fd);
            return tt_make_error_cstr("Could not read process output");
        }
        if (n == 0) break;
        pos += (size_t)n;
    }
    close(fd);
    return tt_make_result(status, buf, pos);
}

uint64_t tt_run_command(const uint8_t *ptr, size_t len, uint32_t cmd_id) {
    const char *argv_sort[] = { "/usr/bin/sort", NULL };
    const char *argv_sort_r[] = { "/usr/bin/sort", "--reverse", NULL };
    const char *argv_sort_rand[] = { "/usr/bin/sort", "--random-sort", NULL };
    const char *argv_html_enc[] = { "/usr/bin/perl", "-MHTML::Entities", "-pe", "encode_entities($_)", NULL };
    const char *argv_html_dec[] = { "/usr/bin/perl", "-MHTML::Entities", "-pe", "decode_entities($_)", NULL };
    const char *argv_b64_dec[] = { "/usr/bin/base64", "--decode", NULL };

    char *const *argv = NULL;
    switch (cmd_id) {
        case 0: argv = (char *const *)argv_sort; break;
        case 1: argv = (char *const *)argv_sort_r; break;
        case 2: argv = (char *const *)argv_sort_rand; break;
        case 3: argv = (char *const *)argv_html_enc; break;
        case 4: argv = (char *const *)argv_html_dec; break;
        case 5: argv = (char *const *)argv_b64_dec; break;
        default: return (uint64_t)(uintptr_t)tt_make_error_cstr("Failed to generate textual output");
    }

    const char *tmp_base = getenv("TMPDIR");
    if (!tmp_base || tmp_base[0] == '\0') {
        tmp_base = "/tmp";
    }
    size_t base_len = strlen(tmp_base);
    bool needs_slash = base_len > 0 && tmp_base[base_len - 1] != '/';
    const char *suffix = "tt-proc-XXXXXX";
    size_t dir_cap = base_len + (needs_slash ? 1 : 0) + strlen(suffix) + 1;
    char *dir_tmpl = (char *)malloc(dir_cap);
    if (!dir_tmpl) {
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Out of memory");
    }
    snprintf(dir_tmpl, dir_cap, "%s%s%s", tmp_base, needs_slash ? "/" : "", suffix);

    if (!mkdtemp(dir_tmpl)) {
        free(dir_tmpl);
        return (uint64_t)(uintptr_t)tt_make_error_cstr("Could not create temporary directory");
    }

    size_t path_cap = strlen(dir_tmpl) + 16;
    char *in_path = (char *)malloc(path_cap);
    char *out_path = (char *)malloc(path_cap);
    char *err_path = (char *)malloc(path_cap);
    TTResult *res = NULL;

    if (!in_path || !out_path || !err_path) {
        res = tt_make_error_cstr("Out of memory");
        goto cleanup;
    }

    snprintf(in_path, path_cap, "%s/input", dir_tmpl);
    snprintf(out_path, path_cap, "%s/output", dir_tmpl);
    snprintf(err_path, path_cap, "%s/error", dir_tmpl);

    int in_fd = open(in_path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (in_fd < 0) {
        res = tt_make_error_cstr("Could not create temporary process files");
        goto cleanup;
    }
    bool write_ok = write_all_fd(in_fd, ptr, len);
    close(in_fd);
    if (!write_ok) {
        res = tt_make_error_cstr("Could not create temporary process files");
        goto cleanup;
    }

    int fd_in = open(in_path, O_RDONLY | O_CLOEXEC);
    int fd_out = open(out_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    int fd_err = open(err_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    if (fd_in < 0 || fd_out < 0 || fd_err < 0) {
        if (fd_in >= 0) close(fd_in);
        if (fd_out >= 0) close(fd_out);
        if (fd_err >= 0) close(fd_err);
        res = tt_make_error_cstr("Could not create temporary process files");
        goto cleanup;
    }

    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_adddup2(&fa, fd_in, STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&fa, fd_out, STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&fa, fd_err, STDERR_FILENO);

    pid_t pid = 0;
    int spawn_rc = posix_spawn(&pid, argv[0], &fa, NULL, argv, environ);
    posix_spawn_file_actions_destroy(&fa);
    close(fd_in);
    close(fd_out);
    close(fd_err);

    if (spawn_rc != 0) {
        res = tt_make_error_cstr("Could not launch process");
        goto cleanup;
    }

    int wstatus = 0;
    while (waitpid(pid, &wstatus, 0) < 0) {
        if (errno == EINTR) continue;
        res = tt_make_error_cstr("Could not wait for process");
        goto cleanup;
    }

    if (WIFEXITED(wstatus)) {
        int code = WEXITSTATUS(wstatus);
        res = read_all_file(code == 0 ? out_path : err_path, code == 0 ? 0 : -1);
    } else {
        res = tt_make_error_cstr("Process terminated abnormally");
    }

cleanup:
    if (in_path) { unlink(in_path); free(in_path); }
    if (out_path) { unlink(out_path); free(out_path); }
    if (err_path) { unlink(err_path); free(err_path); }
    rmdir(dir_tmpl);
    free(dir_tmpl);
    return (uint64_t)(uintptr_t)res;
}

int32_t tt_result_status(uint64_t handle) {
    if (handle == 0) return -1;
    TTResult *res = (TTResult *)(uintptr_t)handle;
    return res->status;
}

uint64_t tt_result_len(uint64_t handle) {
    if (handle == 0) return 0;
    TTResult *res = (TTResult *)(uintptr_t)handle;
    return (uint64_t)res->len;
}

uint64_t tt_result_copy_and_free(uint64_t handle, uint8_t *dst, size_t dst_len) {
    if (handle == 0) return 0;
    TTResult *res = (TTResult *)(uintptr_t)handle;
    size_t n = res->len < dst_len ? res->len : dst_len;
    if (n > 0 && res->data != NULL && dst != NULL) {
        memcpy(dst, res->data, n);
    }
    free(res->data);
    free(res);
    return (uint64_t)n;
}
