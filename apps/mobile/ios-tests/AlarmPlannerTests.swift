import XCTest

@testable import App

final class AlarmPlannerTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func spec(
        _ id: String, in seconds: TimeInterval, alarm: Bool = false, every interval: Double = 0
    ) -> AlarmSpec {
        AlarmSpec(
            occurrenceId: id, reminderId: "r-\(id)",
            fireAtMs: now.addingTimeInterval(seconds).timeIntervalSince1970 * 1000, title: id, body: "",
            soundIntervalSeconds: interval, alarm: alarm, confirmDone: nil, unscheduled: nil)
    }

    private func offsets(_ planned: [AlarmPlanner.Planned]) -> [TimeInterval] {
        planned.map { $0.at.timeIntervalSince(now) }
    }

    func testAnAlarmIsArmedWithTheRingsThatFollowIfNobodyAnswers() {
        let plan = AlarmPlanner.plan(specs: [spec("a", in: 60, alarm: true)], announced: [], now: now)
        XCTAssertEqual(offsets(plan.rings), [60, 360, 660, 960, 1260, 1560])
        XCTAssertTrue(plan.notifications.isEmpty)
    }

    func testPlanningAgainLaterKeepsTheSameIdsAndInstants() {
        let alarm = spec("a", in: 60, alarm: true)
        let first = AlarmPlanner.plan(specs: [alarm], announced: [], now: now)
        let later = AlarmPlanner.plan(
            specs: [alarm], announced: ["a"], now: now.addingTimeInterval(70))
        XCTAssertEqual(Array(first.rings.dropFirst()), Array(later.rings.dropLast()))
    }

    func testWithoutTheAlarmPermissionAnAlarmStillComesBackAsANotification() {
        let plan = AlarmPlanner.plan(
            specs: [spec("a", in: 60, alarm: true)], announced: [], canRing: false, now: now)
        XCTAssertTrue(plan.rings.isEmpty)
        XCTAssertEqual(Array(offsets(plan.notifications).prefix(3)), [60, 360, 660])
    }

    func testANotificationWithoutANagIntervalShowsOnce() {
        let plan = AlarmPlanner.plan(specs: [spec("a", in: 60)], announced: [], now: now)
        XCTAssertEqual(offsets(plan.notifications), [60])
    }

    func testOneThatCameDueOfflineIsShownOnceThenKeepsItsRhythm() {
        let missed = spec("a", in: -90, every: 60)
        // Shown now; then the alert due in 30 seconds; then the repeat, a minute after arming.
        let first = AlarmPlanner.plan(specs: [missed], announced: [], now: now)
        XCTAssertEqual(offsets(first.notifications), [1, 30, 60])
        XCTAssertEqual(first.notifications.map(\.every), [nil, nil, 60])
        let once = AlarmPlanner.plan(specs: [spec("b", in: -90)], announced: ["b"], now: now)
        XCTAssertTrue(once.notifications.isEmpty)
    }

    func testADueNagIsOneRepeatThatPlanningAgainLeavesAlone() {
        let due = spec("a", in: -90, every: 60)
        let first = AlarmPlanner.plan(specs: [due], announced: ["a"], now: now)
        let bridge = first.notifications[0].id
        XCTAssertEqual(first.notifications.map(\.id), [bridge, "a#every60"])
        for later in [10.0, 45, 3600] {
            let again = AlarmPlanner.plan(
                specs: [due], announced: ["a"], repeating: ["a#every60": now], now: now.addingTimeInterval(later))
            // The bridge goes once it has sounded, and nothing is ever added between repeats.
            XCTAssertEqual(again.notifications.map(\.id), later < 30 ? [bridge, "a#every60"] : ["a#every60"])
            XCTAssertEqual(again.notifications.last, first.notifications.last)
        }
    }

    func testAReminderSnoozedElsewhereKeepsNoneOfItsOldAlerts() {
        for alarm in [true, false] {
            let before = AlarmPlanner.plan(
                specs: [spec("a", in: 60, alarm: alarm, every: 300)], announced: [], now: now)
            let after = AlarmPlanner.plan(
                specs: [spec("a", in: 1860 + 7, alarm: alarm, every: 300)], announced: [], now: now)
            let old = Set((before.rings + before.notifications).map(\.id))
            XCTAssertTrue(old.isDisjoint(with: (after.rings + after.notifications).map(\.id)))
        }
    }

    func testTheFirstAlertIsRecognisedWhetherOnTimeOrLate() {
        for seconds in [60.0, -60] {
            let reminder = spec("a", in: seconds)
            let plan = AlarmPlanner.plan(specs: [reminder], announced: [], now: now)
            XCTAssertTrue(AlarmPlanner.firstAlertIds(reminder).contains(plan.notifications[0].id))
        }
    }

    func testDueNagsLeaveRoomForWhatIsComing() {
        let due = (0..<10).map { spec("d\($0)", in: -90, every: 60) }
        let coming = (0..<40).map { spec("c\($0)", in: 86_400 + Double($0)) }
        let plan = AlarmPlanner.plan(
            specs: due + coming, announced: Set(due.map(\.occurrenceId)), now: now)
        XCTAssertEqual(Set(plan.notifications.map(\.spec.occurrenceId)).count, 50)
    }

    func testAFrequentNagNeverCrowdsOutAnotherRemindersFirstAlert() {
        let nagging = spec("nag", in: 10, every: 60)
        let tomorrow = (0..<20).map { spec("t\($0)", in: 86_400 + Double($0)) }
        let plan = AlarmPlanner.plan(specs: [nagging] + tomorrow, announced: [], now: now)
        XCTAssertEqual(plan.notifications.count, AlarmPlanner.notificationLimit)
        let ids = Set(plan.notifications.map(\.spec.occurrenceId))
        XCTAssertEqual(ids.count, 21)
    }

    func testMoreRemindersThanTheLimitKeepTheSoonest() {
        let many = (0..<80).map { spec("m\($0)", in: Double($0 + 1) * 60) }
        let plan = AlarmPlanner.plan(specs: many.shuffled(), announced: [], now: now)
        XCTAssertEqual(offsets(plan.notifications), (1...64).map { Double($0) * 60 })
    }
}
