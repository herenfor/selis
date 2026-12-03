//! Shared helper for executing blocking Tauri command work off the UI thread.

/// Runs blocking work on Tauri's blocking thread pool and maps join failures
/// into the command's own error type.
pub(crate) async fn run_blocking_cmd<T, E, F, M>(
    work: F,
    map_join_error: M,
) -> Result<T, E>
where
    T: Send + 'static,
    E: Send + 'static,
    F: FnOnce() -> Result<T, E> + Send + 'static,
    M: FnOnce(String) -> E,
{
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(result) => result,
        Err(error) => Err(map_join_error(error.to_string())),
    }
}

/// Convenience wrapper for commands whose error type converts from `String`
/// (such as `String` and `LinkedLibraryError`).
pub(crate) async fn run_blocking_with_context<T, E, F>(
    context: &'static str,
    work: F,
) -> Result<T, E>
where
    T: Send + 'static,
    E: From<String> + Send + 'static,
    F: FnOnce() -> Result<T, E> + Send + 'static,
{
    run_blocking_cmd(work, |error| E::from(format!("{context}：{error}"))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn run_blocking_cmd_returns_ok_and_business_errors() {
        let ok: Result<usize, String> = run_blocking_with_context("测试任务失败", || Ok(42)).await;
        assert_eq!(ok.unwrap(), 42);

        let err: Result<(), String> =
            run_blocking_with_context("测试任务失败", || Err("业务错误".to_string())).await;
        assert_eq!(err.unwrap_err(), "业务错误");
    }

    #[tokio::test]
    async fn run_blocking_cmd_maps_worker_panic_to_contextual_error() {
        let err: Result<(), String> = run_blocking_with_context("工作线程失败", || {
            panic!("simulated blocking panic");
        })
        .await;
        let message = err.unwrap_err();
        assert!(message.starts_with("工作线程失败："), "unexpected: {message}");
    }
}
