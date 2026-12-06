// Dev bridge for the browser build: `npm run coach`, then Vite proxies /coach to 127.0.0.1:5199.
// Must keep printing the bound port on startup: it is the only way to find it after a port fallback.
import Foundation

// Line-buffer stdout so the port line shows up when output is piped (npm, a log file), not only on a TTY.
setvbuf(stdout, nil, _IOLBF, 0)
let server = CoachServer(root: nil)
server.start(preferred: 5199) { result in
    switch result {
    case .success(let port):
        print("Gnomus coach bridge on http://127.0.0.1:\(port)  (\(CoachServer.availability().1))")
    case .failure(let error):
        FileHandle.standardError.write(Data("gnomus coach: \(error)\n".utf8))
        exit(1)
    }
}
dispatchMain()
