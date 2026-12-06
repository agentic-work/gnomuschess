// Load protection for the on-device model, without the model, so it runs and is tested on any OS: answers are
// cached with the least recently used one leaving first, a request for an answer already on its way waits for that
// generation, one generation runs at a time, and at most `queueLimit` questions wait their turn. A generation ends
// once, by its answer or its time box, whichever comes first; the other then reaches no one.

/// What becomes of a request for an answer.
enum Admission: Equatable {
    /// The answer, from the cache.
    case cached(String)
    /// The same question is already queued or being answered; the waiter gets that answer.
    case joined
    /// The question waits for its own generation.
    case queued
    /// The queue is full.
    case busy
}

/// `Waiter` is who gets the answer (a connection); `Job` is what the model needs to produce it.
struct CoachQueue<Waiter, Job> {
    let cacheLimit: Int
    let queueLimit: Int
    private var cache: [String: String] = [:]
    private var recency: [String] = []  // cache keys, least recently used first
    private var waiters: [String: [Waiter]] = [:]
    private var pending: [(key: String, job: Job)] = []  // oldest first, not counting the running generation
    private var running: Int?  // the serial of the running generation
    private var started = 0

    /// A question being answered, as `next` hands it out and `finish` takes it back.
    struct Generation {
        let key: String
        let job: Job
        fileprivate let serial: Int
    }

    init(cacheLimit: Int, queueLimit: Int) {
        self.cacheLimit = cacheLimit
        self.queueLimit = queueLimit
    }

    mutating func admit(_ key: String, job: Job, waiter: Waiter) -> Admission {
        if let answer = cache[key] {
            recency.removeAll { $0 == key }
            recency.append(key)
            return .cached(answer)
        }
        if waiters[key] != nil {
            waiters[key, default: []].append(waiter)
            return .joined
        }
        guard pending.count < queueLimit else { return .busy }
        waiters[key] = [waiter]
        pending.append((key, job))
        return .queued
    }

    /// The question to answer now, or nil while a generation runs or none is waiting.
    mutating func next() -> Generation? {
        guard running == nil, !pending.isEmpty else { return nil }
        let (key, job) = pending.removeFirst()
        started += 1
        running = started
        return Generation(key: key, job: job, serial: started)
    }

    /// Ends `generation`, caching its answer when there is one, and returns who waited for it. A generation that has
    /// already ended (its time box ran out before its late answer came) changes nothing and reaches no one.
    mutating func finish(_ generation: Generation, answer: String?) -> [Waiter] {
        guard running == generation.serial else { return [] }
        running = nil
        let key = generation.key
        if let answer {
            cache[key] = answer
            recency.append(key)
            if recency.count > cacheLimit { cache.removeValue(forKey: recency.removeFirst()) }
        }
        return waiters.removeValue(forKey: key) ?? []
    }
}
