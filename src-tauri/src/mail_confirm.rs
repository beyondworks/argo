// 메일 보내기·영구 삭제 확인 — 앱이 띄우는 OS 확인 창에서 사람이 [확인]을 눌러야만 서명이 나온다(2026-12-09 팀장 결정).
// 왜 앱(Rust)인가: 에이전트는 같은 OS 계정의 사이드카 자식이라 서버 HTTP·env·파일은 흉내 낼 수 있지만, 이 앱 프로세스의 메모리(비밀 키)와
// 앱 웹뷰의 IPC(invoke)에는 닿지 않는다. 그래서 서명 키는 앱이 켜질 때 여기서 만들고 메모리에만 두며, 서버에는 **공개 키만** env로 준다
// (공개 키는 자식이 물려받아도 서명을 만들 수 없다). 서버(src/mail-confirm.mjs)는 공개 키가 있으면 이 서명만 받는다.
// 확인 창 글과 서명 대상(op·계정·digest·만료)은 웹뷰가 넘긴 값이 아니라 **이 앱이 띄운 사이드카**에 nonce로 직접 물어 받는다
// (GET /api/companies/{ws}/email/confirmView?nonce=) — 웹뷰에 다른 글을 보여 주고 다른 내용을 서명하게 하는 길이 없다.
// 서명 대상: "argo-mail-confirm.v1\n{nonce}\n{op}\n{account}\n{digest}\n{exp}" — 서버 confirmMessage()와 같다(고정 시드 벡터 시험이 잠근다).
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

static KEY: OnceLock<Option<Ed25519KeyPair>> = OnceLock::new();
static PORT: AtomicU16 = AtomicU16::new(0);

fn key() -> Option<&'static Ed25519KeyPair> {
    KEY.get_or_init(|| {
        let rng = SystemRandom::new();
        let doc = Ed25519KeyPair::generate_pkcs8(&rng).ok()?;
        Ed25519KeyPair::from_pkcs8(doc.as_ref()).ok()
    })
    .as_ref()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// 사이드카 env ARGO_CONFIRM_PUBKEY 값(공개 키 32바이트 hex). 키를 못 만들면 None — 서버는 서버 토큰 방식으로 돈다.
pub fn public_key_hex() -> Option<String> {
    key().map(|k| hex(k.public_key().as_ref()))
}

/// 이 앱이 띄운 사이드카 포트(확인 창 글을 그 서버에서만 읽는다)
pub fn set_port(p: u16) {
    PORT.store(p, Ordering::SeqCst);
}

/// 서명할 줄 — 서버 confirmMessage()와 같은 모양
pub fn message(nonce: &str, op: &str, account: &str, digest: &str, exp: u64) -> String {
    format!("argo-mail-confirm.v1\n{nonce}\n{op}\n{account}\n{digest}\n{exp}")
}

fn token_ok(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

#[derive(serde::Deserialize)]
pub struct ConfirmRequest {
    ws: String,
    nonce: String,
}

#[derive(serde::Deserialize, Debug)]
struct View {
    op: String,
    account: String,
    digest: String,
    exp: u64,
    title: String,
    body: String,
    lang: Option<String>,
}

/// 단추 글은 앱이 정한다(웹뷰가 넘긴 글을 쓰지 않는다) — 서버가 준 화면 언어(ko|en)와 op로
fn labels(op: &str, lang: Option<&str>) -> (&'static str, &'static str) {
    let en = lang == Some("en");
    match (op, en) {
        ("purge", false) => ("영구 삭제", "취소"),
        ("purge", true) => ("Delete", "Cancel"),
        (_, false) => ("보내기", "취소"),
        (_, true) => ("Send", "Cancel"),
    }
}

fn view_ok(v: &View) -> bool {
    matches!(v.op.as_str(), "send" | "draftSend" | "purge") && token_ok(&v.account, 64) && v.digest.len() == 64 && v.digest.bytes().all(|c| c.is_ascii_hexdigit())
}

/// HTTP/1.0 응답 → 본문(200일 때만). 1.0 요청이라 청크 인코딩이 없다
fn parse_response(raw: &[u8]) -> Result<View, String> {
    let text = String::from_utf8_lossy(raw);
    let (head, body) = text.split_once("\r\n\r\n").ok_or("bad response")?;
    let status = head.split_whitespace().nth(1).unwrap_or("");
    if status != "200" {
        return Err(format!("status {status}"));
    }
    let v: View = serde_json::from_str(body).map_err(|e| e.to_string())?;
    if !view_ok(&v) {
        return Err("bad view".into());
    }
    Ok(v)
}

fn fetch_view(ws: &str, nonce: &str) -> Result<View, String> {
    let port = PORT.load(Ordering::SeqCst);
    if port == 0 {
        return Err("unavailable".into());
    }
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    let req = format!("GET /api/companies/{ws}/email/confirmView?nonce={nonce} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\n\r\n");
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    s.take(65_536).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    parse_response(&buf)
}

/// 화면이 부른다: invoke('mail_confirm', { req: { ws, nonce } }) → 서명 hex. 단추 글은 앱이 언어·op로 정한다.
/// 사람이 취소하면 Err("denied"), 키·서버가 없으면 Err("unavailable"), 확인이 없거나 지났으면 Err("status 404").
#[tauri::command]
pub async fn mail_confirm(app: tauri::AppHandle, req: ConfirmRequest) -> Result<String, String> {
    let ws_ok = !req.ws.is_empty() && req.ws.len() <= 128 && req.ws.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-');
    if !ws_ok || !token_ok(&req.nonce, 64) {
        return Err("invalid".into());
    }
    let k = key().ok_or_else(|| "unavailable".to_string())?;
    let (ws, nonce) = (req.ws.clone(), req.nonce.clone());
    let view = tauri::async_runtime::spawn_blocking(move || fetch_view(&ws, &nonce)).await.map_err(|e| e.to_string())??;
    let clip = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    let (ok, cancel) = labels(&view.op, view.lang.as_deref());
    let dialog = app
        .dialog()
        .message(clip(&view.body, 20_000)) // 서버가 20,000자를 넘는 글은 확인을 내주지 않는다 — 여기서 잘리는 일이 없다
        .title(clip(&view.title, 120))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ok.to_string(), cancel.to_string()));
    let yes = tauri::async_runtime::spawn_blocking(move || dialog.blocking_show()).await.map_err(|e| e.to_string())?;
    if !yes {
        return Err("denied".into());
    }
    let msg = message(&req.nonce, &view.op, &view.account, &view.digest, view.exp);
    Ok(hex(k.sign(msg.as_bytes()).as_ref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{UnparsedPublicKey, ED25519};

    #[test]
    fn sign_verifies_with_public_key_and_binds_every_field() {
        let k = key().expect("키");
        let m = message("n1", "send", "g0123456789abcdef", &"a".repeat(64), 1_700_000_000_000);
        let sig = k.sign(m.as_bytes());
        let pk = UnparsedPublicKey::new(&ED25519, k.public_key().as_ref());
        assert!(pk.verify(m.as_bytes(), sig.as_ref()).is_ok());
        let other = message("n1", "purge", "g0123456789abcdef", &"a".repeat(64), 1_700_000_000_000);
        assert!(pk.verify(other.as_bytes(), sig.as_ref()).is_err());
        assert_eq!(public_key_hex().unwrap().len(), 64);
    }

    /// 서버(node)와 같은 줄·같은 서명인가 — 고정 시드로 만든 서명이 test/mail-confirm.test.mjs의 벡터와 같아야 한다
    #[test]
    fn matches_node_vector() {
        let k = Ed25519KeyPair::from_seed_unchecked(&[1u8; 32]).unwrap();
        assert_eq!(hex(k.public_key().as_ref()), "8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c");
        let m = message("n1", "send", "g0123456789abcdef", &"a".repeat(64), 1_700_000_000_000);
        assert_eq!(hex(k.sign(m.as_bytes()).as_ref()), "bb2c7731c1236960d24a1aab21b1a9674f294028da1a3ce7f4036e909a11cc0fc1f221f72c73bb5074e71035e98926ef74e226517d373f43ccff00a4983aa20b");
    }

    #[test]
    fn parses_only_valid_200_views() {
        let ok = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{{\"op\":\"send\",\"account\":\"g0123456789abcdef\",\"digest\":\"{}\",\"exp\":1,\"title\":\"t\",\"body\":\"b\"}}", "0".repeat(64));
        assert_eq!(parse_response(ok.as_bytes()).unwrap().op, "send");
        assert!(parse_response(b"HTTP/1.1 404 Not Found\r\n\r\n{\"error\":\"not_found\"}").is_err());
        let bad_op = ok.replace("\"send\"", "\"trash\"");
        assert!(parse_response(bad_op.as_bytes()).is_err());
        let bad_digest = ok.replace(&"0".repeat(64), "zz");
        assert!(parse_response(bad_digest.as_bytes()).is_err());
        assert!(!token_ok("a\nb", 64));
    }

    #[test]
    fn button_labels_are_fixed_by_op_and_lang() {
        assert_eq!(labels("send", Some("ko")), ("보내기", "취소"));
        assert_eq!(labels("draftSend", Some("en")), ("Send", "Cancel"));
        assert_eq!(labels("purge", None), ("영구 삭제", "취소"));
        assert_eq!(labels("purge", Some("en")), ("Delete", "Cancel"));
    }
}
