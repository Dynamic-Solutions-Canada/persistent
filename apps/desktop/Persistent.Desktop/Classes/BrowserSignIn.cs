using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace Persistent.Desktop.Classes;

/// <summary>
/// One attempt to sign in through the system browser (docs/auth-architecture.md, "Desktop
/// apps: signing in through the browser"). It listens on this computer only, gives the URL to
/// open, and waits for the browser to come back with a one-time code. The code is useless
/// without <see cref="Verifier"/>, which never leaves the app until the hosted page redeems
/// both. No UI or Windows API here, so the portable host tests exercise the real listener.
/// </summary>
internal sealed class BrowserSignIn : IDisposable
{
    private const string CallbackPath = "/signed-in";

    /// <summary>The longest request accepted; a real one is a few hundred bytes plus headers.</summary>
    private const int MaxRequestBytes = 16 * 1024;

    /// <summary>How long one connection may take to send its request.</summary>
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(10);

    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource _stop;
    private readonly TaskCompletionSource<string?> _code = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly string _state = NewToken();
    private readonly string _finishedUrl;

    /// <summary>The secret that redeems the code.</summary>
    public string Verifier { get; } = NewToken();

    /// <summary>The page to open in the system browser.</summary>
    public string BrowserUrl { get; }

    /// <summary>Start listening. Throws when no local port can be opened.</summary>
    /// <param name="server">The configured server, without a trailing slash.</param>
    /// <param name="timeout">How long the user has to finish in the browser.</param>
    public BrowserSignIn(string server, TimeSpan timeout)
    {
        _listener.Start();
        int port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        string challenge = Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(Verifier)));
        BrowserUrl = $"{server}/desktop-sign-in?port={port}&state={_state}&challenge={challenge}";
        _finishedUrl = $"{server}/desktop-sign-in?result=done";

        _stop = new CancellationTokenSource(timeout);
        _stop.Token.Register(() =>
        {
            _listener.Stop();
            _code.TrySetResult(null);
        });
        _ = AcceptAsync();
    }

    /// <summary>The code the browser brought back, or null when the attempt timed out or was replaced.</summary>
    public Task<string?> WaitForCodeAsync() => _code.Task;

    public void Dispose() => _stop.Cancel();

    /// <summary>Answer connections side by side: browsers open spare ones that never send anything.</summary>
    private async Task AcceptAsync()
    {
        try
        {
            while (true)
            {
                var client = await _listener.AcceptTcpClientAsync(_stop.Token);
                _ = AnswerAsync(client);
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or SocketException or ObjectDisposedException)
        {
            // Stopped: the attempt finished, timed out or was replaced.
        }
    }

    private async Task AnswerAsync(TcpClient client)
    {
        using (client)
        {
            string? code = null;
            try
            {
                using var limit = new CancellationTokenSource(RequestTimeout);
                var stream = client.GetStream();
                code = CodeFrom(await ReadRequestLineAsync(stream, limit.Token));

                string reply = code == null
                    ? "HTTP/1.1 404 Not Found\r\n"
                    : $"HTTP/1.1 302 Found\r\nLocation: {_finishedUrl}\r\nReferrer-Policy: no-referrer\r\n";
                await stream.WriteAsync(
                    Encoding.ASCII.GetBytes(reply + "Cache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
                    limit.Token);
            }
            catch (Exception ex) when (ex is IOException or OperationCanceledException or SocketException)
            {
                // That connection went away. A code it already brought still counts, below.
            }

            // After the reply, so the browser is not left on a dead page.
            if (code != null && _code.TrySetResult(code)) Dispose();
        }
    }

    /// <summary>
    /// Read the whole request head, so closing the connection afterwards does not reset it,
    /// and return its first line.
    /// </summary>
    private static async Task<string> ReadRequestLineAsync(NetworkStream stream, CancellationToken cancel)
    {
        var buffer = new byte[MaxRequestBytes];
        int length = 0;
        while (length < buffer.Length)
        {
            int read = await stream.ReadAsync(buffer.AsMemory(length), cancel);
            if (read == 0) break;
            length += read;
            if (buffer.AsSpan(0, length).IndexOf("\r\n\r\n"u8) >= 0) break;
        }

        string head = Encoding.ASCII.GetString(buffer, 0, length);
        int end = head.IndexOf("\r\n", StringComparison.Ordinal);
        return end < 0 ? "" : head[..end];
    }

    /// <summary>The code in a callback carrying this attempt's state, or null for anything else.</summary>
    private string? CodeFrom(string requestLine)
    {
        string[] parts = requestLine.Split(' ');
        if (parts.Length != 3 || parts[0] != "GET" || !parts[1].StartsWith(CallbackPath + "?", StringComparison.Ordinal))
            return null;

        string? code = null, state = null;
        foreach (string pair in parts[1][(CallbackPath.Length + 1)..].Split('&'))
        {
            if (pair.StartsWith("code=", StringComparison.Ordinal)) code = pair["code=".Length..];
            if (pair.StartsWith("state=", StringComparison.Ordinal)) state = pair["state=".Length..];
        }

        bool ours = state != null && CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(state), Encoding.ASCII.GetBytes(_state));
        return ours && IsToken(code) ? code : null;
    }

    /// <summary>Whether a value is 32 bytes in base64url, the shape of every token here.</summary>
    private static bool IsToken(string? value) =>
        value is { Length: 43 } && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    private static string NewToken() => Base64Url(RandomNumberGenerator.GetBytes(32));

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
