// The coach server's load protection (CoachQueue.swift): the answer cache, shared generations and the bounded queue.
import XCTest

final class CoachQueueTests: XCTestCase {
    private typealias Queue = CoachQueue<Int, String>

    func testAFirstRequestIsQueuedAndBecomesTheNextGeneration() {
        var queue = Queue(cacheLimit: 2, queueLimit: 2)

        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 1), .queued)
        XCTAssertEqual(queue.next()?.job, "prompt a")
    }

    func testOnlyOneGenerationRunsAtATime() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 2)
        _ = queue.admit("a", job: "prompt a", waiter: 1)
        _ = queue.admit("b", job: "prompt b", waiter: 2)

        let first = try XCTUnwrap(queue.next())
        XCTAssertEqual(first.key, "a")
        XCTAssertNil(queue.next())
        _ = queue.finish(first, answer: "answer a")
        XCTAssertEqual(queue.next()?.key, "b")
    }

    func testARequestForAnAnswerAlreadyComingWaitsForThatGeneration() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        _ = queue.admit("a", job: "prompt a", waiter: 1)

        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 2), .joined)
        let generation = try XCTUnwrap(queue.next())
        XCTAssertEqual(queue.finish(generation, answer: "answer a"), [1, 2])
    }

    func testAFullQueueRefusesANewQuestion() {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        _ = queue.admit("a", job: "prompt a", waiter: 1)

        XCTAssertEqual(queue.admit("b", job: "prompt b", waiter: 2), .busy)
    }

    func testTheRunningGenerationDoesNotTakeAPlaceInTheQueue() {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        _ = queue.admit("a", job: "prompt a", waiter: 1)
        _ = queue.next()

        XCTAssertEqual(queue.admit("b", job: "prompt b", waiter: 2), .queued)
    }

    func testAFinishedAnswerIsServedFromTheCache() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        _ = queue.admit("a", job: "prompt a", waiter: 1)
        let generation = try XCTUnwrap(queue.next())
        _ = queue.finish(generation, answer: "answer a")

        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 2), .cached("answer a"))
    }

    func testAFailedGenerationIsNotCached() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        _ = queue.admit("a", job: "prompt a", waiter: 1)
        let generation = try XCTUnwrap(queue.next())

        XCTAssertEqual(queue.finish(generation, answer: nil), [1])
        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 2), .queued)
    }

    func testTheLeastRecentlyUsedAnswerLeavesAFullCache() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 1)
        for key in ["a", "b"] { try answer(key, in: &queue) }
        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 0), .cached("answer a"))
        try answer("c", in: &queue)

        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 0), .cached("answer a"))
        XCTAssertEqual(queue.admit("b", job: "prompt b", waiter: 0), .queued)
    }

    func testAGenerationEndedByItsTimeBoxReleasesItsWaitersAndTheQueue() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 2)
        _ = queue.admit("hung", job: "prompt hung", waiter: 1)
        _ = queue.admit("next", job: "prompt next", waiter: 2)
        let hung = try XCTUnwrap(queue.next())

        XCTAssertEqual(queue.finish(hung, answer: nil), [1])
        XCTAssertEqual(queue.next()?.key, "next")
    }

    func testTheLateAnswerOfAGenerationThatTimedOutReachesNoOneAndIsNotCached() throws {
        var queue = Queue(cacheLimit: 2, queueLimit: 2)
        _ = queue.admit("a", job: "prompt a", waiter: 1)
        let timedOut = try XCTUnwrap(queue.next())
        _ = queue.finish(timedOut, answer: nil)
        _ = queue.admit("a", job: "prompt a", waiter: 2)
        let retry = try XCTUnwrap(queue.next())

        XCTAssertEqual(queue.finish(timedOut, answer: "late answer"), [])
        XCTAssertNil(queue.next(), "the retry is still the running generation")
        XCTAssertEqual(queue.finish(retry, answer: "answer a"), [2])
        XCTAssertEqual(queue.admit("a", job: "prompt a", waiter: 3), .cached("answer a"))
    }

    /// Runs the question `key` through the queue to its answer, "answer <key>".
    private func answer(_ key: String, in queue: inout Queue) throws {
        _ = queue.admit(key, job: "prompt \(key)", waiter: 0)
        let generation = try XCTUnwrap(queue.next())
        _ = queue.finish(generation, answer: "answer \(key)")
    }
}
