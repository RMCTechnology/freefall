import Foundation

// Mirror of the parts of `packages/protocol/src/workspace.ts` and
// `packages/protocol/src/recipes.ts` that travel on the client wire protocol.
// Admin-only contracts (Workspace, Policy, Seat, AuditRecord, TelemetrySpan,
// HTTP bodies) are consumed by the web console, not by this client.

/// Commercial plan tier.
public enum PlanTier: String, Codable, Sendable, CaseIterable {
    case personal, pro, business, enterprise
}

/// Usage warning thresholds in percent (FR-19).
public enum UsageThreshold: Int, Codable, Sendable, CaseIterable {
    case fifty = 50
    case ninety = 90
    case hundred = 100
}

/// The user's local app policy, sent in `session.start` (merged server-side; stricter wins).
public struct AppPolicySnapshot: Codable, Sendable, Hashable {
    public var appAllowlist: [BundleId]
    public var appBlocklist: [BundleId]

    public init(appAllowlist: [BundleId] = [], appBlocklist: [BundleId] = []) {
        self.appAllowlist = appAllowlist
        self.appBlocklist = appBlocklist
    }

    private enum CodingKeys: String, CodingKey { case appAllowlist, appBlocklist }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        appAllowlist = try c.decodeIfPresent([BundleId].self, forKey: .appAllowlist) ?? []
        appBlocklist = try c.decodeIfPresent([BundleId].self, forKey: .appBlocklist) ?? []
    }
}

/// Type of a recipe parameter.
public enum RecipeParamType: String, Codable, Sendable, CaseIterable {
    case string, number, boolean, date, email, url
}

/// Declared recipe parameter.
public struct RecipeParam: Codable, Sendable, Hashable {
    public var name: String
    public var type: RecipeParamType
    public var description: String?
    public var required: Bool
    public var `default`: ScalarValue?

    public init(name: String, type: RecipeParamType, description: String? = nil, required: Bool = true, default: ScalarValue? = nil) {
        self.name = name
        self.type = type
        self.description = description
        self.required = required
        self.default = `default`
    }

    private enum CodingKeys: String, CodingKey { case name, type, description, required, `default` }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        type = try c.decode(RecipeParamType.self, forKey: .type)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        required = try c.decodeIfPresent(Bool.self, forKey: .required) ?? true
        `default` = try c.decodeIfPresent(ScalarValue.self, forKey: .default)
    }
}

/// Session-independent description of an element, used to re-find a recipe target.
public struct ElementLocator: Codable, Sendable, Hashable {
    /// Window-relative position hint (0...1 of window width/height).
    public struct RelativePosition: Codable, Sendable, Hashable {
        public var x: Double
        public var y: Double

        public init(x: Double, y: Double) {
            self.x = x
            self.y = y
        }
    }

    public enum Source: String, Codable, Sendable { case ax, dom }

    public var source: Source
    public var role: String?
    public var label: String?
    public var identifier: String?
    public var path: [String]?
    public var relativePosition: RelativePosition?

    public init(
        source: Source,
        role: String? = nil,
        label: String? = nil,
        identifier: String? = nil,
        path: [String]? = nil,
        relativePosition: RelativePosition? = nil
    ) {
        self.source = source
        self.role = role
        self.label = label
        self.identifier = identifier
        self.path = path
        self.relativePosition = relativePosition
    }
}

/// One recorded recipe step.
public struct RecipeStep: Codable, Sendable, Hashable {
    public var id: String
    public var description: String
    public var action: Action
    /// Locators keyed by action field (`target`, `from`, `to`, `ref`).
    public var locators: [String: ElementLocator]
    public var expectedApp: BundleId?
    public var actionClass: ActionClass
    public var riskCategory: RiskCategory

    public init(
        id: String,
        description: String,
        action: Action,
        locators: [String: ElementLocator] = [:],
        expectedApp: BundleId? = nil,
        actionClass: ActionClass,
        riskCategory: RiskCategory
    ) {
        self.id = id
        self.description = description
        self.action = action
        self.locators = locators
        self.expectedApp = expectedApp
        self.actionClass = actionClass
        self.riskCategory = riskCategory
    }

    private enum CodingKeys: String, CodingKey { case id, description, action, locators, expectedApp, actionClass, riskCategory }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        description = try c.decode(String.self, forKey: .description)
        action = try c.decode(Action.self, forKey: .action)
        locators = try c.decodeIfPresent([String: ElementLocator].self, forKey: .locators) ?? [:]
        expectedApp = try c.decodeIfPresent(BundleId.self, forKey: .expectedApp)
        actionClass = try c.decode(ActionClass.self, forKey: .actionClass)
        riskCategory = try c.decode(RiskCategory.self, forKey: .riskCategory)
    }
}

/// A saved recipe (FR-16).
public struct Recipe: Codable, Sendable, Hashable {
    public var id: String
    public var workspaceId: String
    public var ownerId: String
    public var name: String
    public var description: String?
    public var locale: SessionLocale?
    public var params: [RecipeParam]
    public var steps: [RecipeStep]
    public var sourceSessionId: String?
    public var version: Int
    public var createdAt: Timestamp
    public var updatedAt: Timestamp

    public init(
        id: String,
        workspaceId: String,
        ownerId: String,
        name: String,
        description: String? = nil,
        locale: SessionLocale? = nil,
        params: [RecipeParam],
        steps: [RecipeStep],
        sourceSessionId: String? = nil,
        version: Int = 1,
        createdAt: Timestamp,
        updatedAt: Timestamp
    ) {
        self.id = id
        self.workspaceId = workspaceId
        self.ownerId = ownerId
        self.name = name
        self.description = description
        self.locale = locale
        self.params = params
        self.steps = steps
        self.sourceSessionId = sourceSessionId
        self.version = version
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, workspaceId, ownerId, name, description, locale, params, steps, sourceSessionId, version, createdAt, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        workspaceId = try c.decode(String.self, forKey: .workspaceId)
        ownerId = try c.decode(String.self, forKey: .ownerId)
        name = try c.decode(String.self, forKey: .name)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        locale = try c.decodeIfPresent(SessionLocale.self, forKey: .locale)
        params = try c.decode([RecipeParam].self, forKey: .params)
        steps = try c.decode([RecipeStep].self, forKey: .steps)
        sourceSessionId = try c.decodeIfPresent(String.self, forKey: .sourceSessionId)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        updatedAt = try c.decode(Timestamp.self, forKey: .updatedAt)
    }
}

/// Lightweight recipe listing row.
public struct RecipeSummary: Codable, Sendable, Hashable {
    public var id: String
    public var name: String
    public var description: String?
    public var params: [RecipeParam]
    public var updatedAt: Timestamp
    public var stepCount: Int

    public init(id: String, name: String, description: String? = nil, params: [RecipeParam], updatedAt: Timestamp, stepCount: Int) {
        self.id = id
        self.name = name
        self.description = description
        self.params = params
        self.updatedAt = updatedAt
        self.stepCount = stepCount
    }
}

/// Argument values for a recipe run.
public typealias RecipeArgs = [String: ScalarValue]
