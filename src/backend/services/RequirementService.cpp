#include "RequirementService.h"
#include <windows.h>
#include <sstream>
#include <chrono>
#include <iomanip>
#include <algorithm>
#include <random>
#include <map>
#include <set>

static std::wstring widen(const std::string &s)
{
    if (s.empty())
        return {};
    int sz = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (sz <= 0)
        return {};
    std::wstring out(sz, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], sz);
    return out;
}

static std::string narrow(const std::wstring &w)
{
    if (w.empty())
        return {};
    int sz = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (sz <= 0)
        return {};
    std::string out(sz, 0);
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &out[0], sz, nullptr, nullptr);
    return out;
}

static std::string generateUid(const std::string &prefix)
{
    static uint64_t counter = 1000;
    auto nowUs = std::chrono::duration_cast<std::chrono::microseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
    ++counter;
    return prefix + "_" + std::to_string(nowUs) + "_" + std::to_string(counter);
}

static std::string todayDateStr()
{
    auto now = std::chrono::system_clock::now();
    auto t = std::chrono::system_clock::to_time_t(now);
    std::tm tm{};
    localtime_s(&tm, &t);
    std::ostringstream oss;
    oss << std::put_time(&tm, "%Y-%m-%d");
    return oss.str();
}

static std::string replaceAllStr(std::string str, const std::string &from, const std::string &to)
{
    if (from.empty())
        return str;
    size_t start_pos = 0;
    while ((start_pos = str.find(from, start_pos)) != std::string::npos)
    {
        str.replace(start_pos, from.length(), to);
        start_pos += to.length();
    }
    return str;
}

bool RequirementService::initialize(const std::wstring &workspaceDir)
{
    return persistence_.init(workspaceDir);
}

std::wstring RequirementService::getProjectStateAsJson(const std::wstring &extraAction,
                                                       const std::string &statusMessage)
{
    Json root = Json::object();
    root["action"] = narrow(extraAction);

    Json payload = Json::object();
    payload["workspaceDir"] = persistence_.getWorkspaceDirUtf8();
    payload["currentFilePath"] = narrow(currentProjectFile_);
    payload["statusMessage"] = statusMessage;
    payload["metadata"] = persistence_.getMetadata().toJson();

    Json eqArr = Json::array();
    for (const auto &l : persistence_.getEquivalentLinks())
        eqArr.push_back(l.toJson());
    payload["equivalentLinks"] = eqArr;

    Json prodArr = Json::array();
    for (const auto &p : persistence_.getProducts())
        prodArr.push_back(p.toJson());
    payload["products"] = prodArr;

    Json verArr = Json::array();
    for (const auto &v : persistence_.getVersions())
        verArr.push_back(v.toJson());
    payload["versions"] = verArr;

    Json reqArr = Json::array();
    for (const auto &r : persistence_.getAllRequirements())
        reqArr.push_back(r.toJson());
    payload["requirements"] = reqArr;

    root["payload"] = payload;
    return widen(root.dump());
}

bool RequirementService::newProject(const std::string &projectName, const std::string &author)
{
    currentProjectFile_.clear();
    return persistence_.resetEmptyProject(projectName, author);
}

bool RequirementService::saveProject(const std::wstring &filePath)
{
    if (filePath.empty())
        return false;
    if (persistence_.saveToRequiraFile(filePath))
    {
        currentProjectFile_ = filePath;
        return true;
    }
    return false;
}

bool RequirementService::loadProject(const std::wstring &filePath)
{
    if (filePath.empty())
        return false;
    if (persistence_.loadFromRequiraFile(filePath))
    {
        currentProjectFile_ = filePath;
        return true;
    }
    return false;
}

bool RequirementService::updateMetadata(const std::string &projectName, const std::string &author, const std::string &createdDatetime)
{
    ProjectMetadata meta = persistence_.getMetadata();
    if (!projectName.empty())
        meta.project_name = projectName;
    if (!author.empty())
        meta.author = author;
    if (!createdDatetime.empty())
        meta.created_datetime = createdDatetime;
    return persistence_.updateMetadata(meta);
}

std::string RequirementService::upsertEquivalentLink(const std::string &id, const std::string &conceptName)
{
    EquivalentLink link;
    link.id = id.empty() ? generateUid("eq") : id;
    link.concept_name = conceptName.empty() ? "Unnamed Concept" : conceptName;
    persistence_.upsertEquivalentLink(link);
    return link.id;
}

bool RequirementService::deleteEquivalentLink(const std::string &id)
{
    return persistence_.deleteEquivalentLink(id);
}

std::string RequirementService::addProduct(const std::string &productName, const std::string &productIcon, const std::string &copyFromProductId)
{
    Product p;
    p.id = generateUid("prod");
    p.product_name = productName.empty() ? "New Product" : productName;
    p.product_icon = productIcon;
    p.focused_requirement_id = "";

    if (!persistence_.insertProduct(p))
        return {};

    // Create initial version 0.0.0
    Version v;
    v.id = generateUid("ver");
    v.product_id = p.id;
    v.version_number = "0.0.0";
    v.version_name = "Initial Version";
    v.version_description = "Initial version";
    v.version_icon = productIcon;
    v.release_date = todayDateStr();

    // If copying from an existing product, copy its latest version's metadata & requirements
    if (!copyFromProductId.empty())
    {
        auto srcVersions = persistence_.getVersionsByProduct(copyFromProductId);
        if (!srcVersions.empty())
        {
            const Version &latestSrcVer = srcVersions.back();
            v.version_number = latestSrcVer.version_number;
            v.version_name = latestSrcVer.version_name;
            v.version_description = latestSrcVer.version_description;
            if (v.version_icon.empty())
                v.version_icon = latestSrcVer.version_icon;

            persistence_.insertVersion(v);

            // Clone all requirements from latestSrcVer into v
            auto srcReqs = persistence_.getRequirementsByVersion(latestSrcVer.id);
            std::vector<Requirement> rootReqs;
            for (const auto &r : srcReqs)
            {
                if (r.parent_id.empty())
                    rootReqs.push_back(r);
            }
            std::sort(rootReqs.begin(), rootReqs.end(), [](const Requirement &a, const Requirement &b) {
                return a.order < b.order;
            });

            std::string firstNewReqId;
            for (size_t i = 0; i < rootReqs.size(); ++i)
            {
                std::string newId = cloneSubtreeInternal(rootReqs[i], p.id, v.id, "", (int)i, srcReqs, true);
                if (firstNewReqId.empty())
                    firstNewReqId = newId;
            }
            if (!firstNewReqId.empty())
            {
                p.focused_requirement_id = firstNewReqId;
                persistence_.updateProduct(p);
            }
            return p.id;
        }
    }

    persistence_.insertVersion(v);
    return p.id;
}

bool RequirementService::updateProduct(const std::string &id, const std::string &productName, const std::string &productIcon, const std::string &focusedReqId)
{
    for (auto &p : persistence_.getProducts())
    {
        if (p.id == id)
        {
            if (!productName.empty())
                p.product_name = productName;
            p.product_icon = productIcon;
            if (!focusedReqId.empty())
                p.focused_requirement_id = focusedReqId;
            return persistence_.updateProduct(p);
        }
    }
    return false;
}

bool RequirementService::deleteProduct(const std::string &id)
{
    return persistence_.deleteProduct(id);
}

bool RequirementService::reorderProducts(const std::vector<std::string> &orderedIds)
{
    return persistence_.reorderProducts(orderedIds);
}

bool RequirementService::setFocusedRequirement(const std::string &productId, const std::string &reqId)
{
    for (auto &p : persistence_.getProducts())
    {
        if (p.id == productId)
        {
            p.focused_requirement_id = reqId;
            return persistence_.updateProduct(p);
        }
    }
    return false;
}

std::string RequirementService::addVersion(const std::string &productId, const std::string &versionNumber,
                                           const std::string &versionName, const std::string &versionDescription,
                                           const std::string &versionIcon, const std::string &releaseDate)
{
    auto existingVersions = persistence_.getVersionsByProduct(productId);
    std::string srcVersionId;
    std::string inheritedIcon = versionIcon;
    if (!existingVersions.empty())
    {
        srcVersionId = existingVersions.back().id;
        if (inheritedIcon.empty())
            inheritedIcon = existingVersions.back().version_icon;
    }

    Version v;
    v.id = generateUid("ver");
    v.product_id = productId;
    v.version_number = versionNumber.empty() ? "0.1.0" : versionNumber;
    v.version_name = versionName;
    v.version_description = versionDescription;
    v.version_icon = inheritedIcon;
    v.release_date = releaseDate.empty() ? todayDateStr() : releaseDate;

    if (!persistence_.insertVersion(v))
        return {};

    // "adding a version always clone from the latest version of the product
    // every requirement and contents of the cloned version is an actual clone on the disk"
    if (!srcVersionId.empty())
    {
        auto srcReqs = persistence_.getRequirementsByVersion(srcVersionId);
        std::map<std::string, std::string> oldToNewId;
        for (const auto &sr : srcReqs)
        {
            oldToNewId[sr.id] = generateUid("req");
        }

        for (const auto &sr : srcReqs)
        {
            Requirement nr = sr;
            nr.id = oldToNewId[sr.id];
            nr.version_id = v.id;
            nr.product_id = productId;
            nr.parent_id = (!sr.parent_id.empty() && oldToNewId.count(sr.parent_id)) ? oldToNewId[sr.parent_id] : "";

            // Physically clone the requirement folder on disk first
            persistence_.cloneRequirementDiskFolder(srcVersionId, sr.id, v.id, nr.id);

            // Rewrite media paths in content so the new version references its own cloned files on disk
            std::string oldPrefix = "versions/" + srcVersionId + "/requirements/" + sr.id + "/";
            std::string newPrefix = "versions/" + v.id + "/requirements/" + nr.id + "/";
            nr.content = replaceAllStr(sr.content, oldPrefix, newPrefix);

            persistence_.insertRequirement(nr);
        }
    }

    return v.id;
}

bool RequirementService::updateVersion(const std::string &id, const std::string &versionNumber,
                                       const std::string &versionName, const std::string &versionDescription,
                                       const std::string &versionIcon, const std::string &releaseDate)
{
    for (auto &v : persistence_.getVersions())
    {
        if (v.id == id)
        {
            if (!versionNumber.empty())
                v.version_number = versionNumber;
            v.version_name = versionName;
            v.version_description = versionDescription;
            v.version_icon = versionIcon;
            if (!releaseDate.empty())
                v.release_date = releaseDate;
            return persistence_.updateVersion(v);
        }
    }
    return false;
}

bool RequirementService::deleteVersion(const std::string &id)
{
    return persistence_.deleteVersion(id);
}

void RequirementService::normalizeSiblingOrders(const std::string &versionId, const std::string &parentId)
{
    auto reqs = persistence_.getRequirementsByVersion(versionId);
    std::vector<Requirement> siblings;
    for (const auto &r : reqs)
    {
        if (r.parent_id == parentId)
            siblings.push_back(r);
    }
    std::sort(siblings.begin(), siblings.end(), [](const Requirement &a, const Requirement &b) {
        if (a.order != b.order)
            return a.order < b.order;
        return a.id < b.id;
    });
    for (size_t i = 0; i < siblings.size(); ++i)
    {
        if (siblings[i].order != static_cast<int>(i))
        {
            siblings[i].order = static_cast<int>(i);
            persistence_.updateRequirement(siblings[i]);
        }
    }
}

std::string RequirementService::addRequirement(const std::string &productId, const std::string &versionId,
                                               const std::string &parentId, const std::string &title, const std::string &color,
                                               const std::string &afterReqId)
{
    auto reqs = persistence_.getRequirementsByVersion(versionId);
    int nextOrder = 0;
    bool foundAfter = false;
    int afterOrder = 0;
    for (const auto &r : reqs)
    {
        if (r.parent_id == parentId)
        {
            nextOrder = (std::max)(nextOrder, r.order + 1);
            if (!afterReqId.empty() && r.id == afterReqId)
            {
                foundAfter = true;
                afterOrder = r.order;
            }
        }
    }

    if (foundAfter)
    {
        for (auto &r : reqs)
        {
            if (r.parent_id == parentId && r.order > afterOrder)
            {
                r.order += 1;
                persistence_.updateRequirement(r);
            }
        }
        nextOrder = afterOrder + 1;
    }

    Requirement nr;
    nr.id = generateUid("req");
    nr.product_id = productId;
    nr.version_id = versionId;
    nr.parent_id = parentId;
    nr.order = nextOrder;
    nr.title = title.empty() ? "New Requirement" : title;
    nr.color = color.empty() ? "#3b82f6" : color;
    nr.equivalent_link_id = "";
    nr.content = R"([{"id":"blk_init","type":"text","value":"","meta":{}}])";
    nr.status = R"({"current":"reference","timestamps":{"draft":"","approved":"","implementing":"","testing":"","completed":"","obsoleted":""}})";

    persistence_.insertRequirement(nr);
    normalizeSiblingOrders(versionId, parentId);
    setFocusedRequirement(productId, nr.id);
    return nr.id;
}

std::string RequirementService::cloneSubtreeInternal(const Requirement &srcRoot, const std::string &targetProductId,
                                                     const std::string &targetVersionId, const std::string &targetParentId,
                                                     int targetOrder, const std::vector<Requirement> &srcVersionReqs,
                                                     bool preserveOrCreateEquivalentLinks)
{
    std::string eqId = srcRoot.equivalent_link_id;
    if (preserveOrCreateEquivalentLinks)
    {
        if (eqId.empty())
        {
            eqId = upsertEquivalentLink("", srcRoot.title);
            // Update source requirement (and any same-title requirements in source product) with this new equivalent_link_id
            for (auto &r : persistence_.getAllRequirements())
            {
                if (r.id == srcRoot.id || (r.product_id == srcRoot.product_id && r.title == srcRoot.title && r.equivalent_link_id.empty()))
                {
                    Requirement updated = r;
                    updated.equivalent_link_id = eqId;
                    persistence_.updateRequirement(updated);
                }
            }
        }
    }

    Requirement nr = srcRoot;
    nr.id = generateUid("req");
    nr.product_id = targetProductId;
    nr.version_id = targetVersionId;
    nr.parent_id = targetParentId;
    nr.order = targetOrder;
    nr.equivalent_link_id = eqId;

    // Physically copy disk folder (content.json + media/)
    persistence_.cloneRequirementDiskFolder(srcRoot.version_id, srcRoot.id, targetVersionId, nr.id);

    // Rewrite media paths inside content JSON
    std::string oldPrefix = "versions/" + srcRoot.version_id + "/requirements/" + srcRoot.id + "/";
    std::string newPrefix = "versions/" + targetVersionId + "/requirements/" + nr.id + "/";
    nr.content = replaceAllStr(srcRoot.content, oldPrefix, newPrefix);

    persistence_.insertRequirement(nr);

    // Clone children recursively
    std::vector<Requirement> children;
    for (const auto &c : srcVersionReqs)
    {
        if (c.parent_id == srcRoot.id)
            children.push_back(c);
    }
    std::sort(children.begin(), children.end(), [](const Requirement &a, const Requirement &b) {
        return a.order < b.order;
    });
    for (size_t i = 0; i < children.size(); ++i)
    {
        cloneSubtreeInternal(children[i], targetProductId, targetVersionId, nr.id, static_cast<int>(i), srcVersionReqs, preserveOrCreateEquivalentLinks);
    }

    return nr.id;
}

std::string RequirementService::addRequirementByCloning(const std::string &sourceReqId, const std::string &targetProductId,
                                                        const std::string &targetVersionId, const std::string &targetParentId,
                                                        const std::string &conceptName)
{
    auto srcOpt = persistence_.getRequirementById(sourceReqId);
    if (!srcOpt)
        return {};

    Requirement src = *srcOpt;
    // Ensure source has an equivalent_link_id
    if (src.equivalent_link_id.empty())
    {
        std::string eqId = upsertEquivalentLink("", conceptName.empty() ? src.title : conceptName);
        src.equivalent_link_id = eqId;
        persistence_.updateRequirement(src);
        // Also link same-title requirements across versions of the source product so version switches stay linked
        for (auto &r : persistence_.getAllRequirements())
        {
            if (r.product_id == src.product_id && r.title == src.title && r.equivalent_link_id.empty())
            {
                Requirement u = r;
                u.equivalent_link_id = eqId;
                persistence_.updateRequirement(u);
            }
        }
    }
    else if (!conceptName.empty())
    {
        upsertEquivalentLink(src.equivalent_link_id, conceptName);
    }

    auto targetReqs = persistence_.getRequirementsByVersion(targetVersionId);
    int nextOrder = 0;
    for (const auto &r : targetReqs)
    {
        if (r.parent_id == targetParentId)
            nextOrder = (std::max)(nextOrder, r.order + 1);
    }

    auto srcVersionReqs = persistence_.getRequirementsByVersion(src.version_id);
    std::string newId = cloneSubtreeInternal(src, targetProductId, targetVersionId, targetParentId, nextOrder, srcVersionReqs, true);
    normalizeSiblingOrders(targetVersionId, targetParentId);
    setFocusedRequirement(targetProductId, newId);
    return newId;
}

bool RequirementService::updateRequirementFull(const Requirement &r)
{
    auto existingOpt = persistence_.getRequirementById(r.id);
    if (!existingOpt)
        return false;

    Requirement merged = *existingOpt;
    merged.title = r.title;
    merged.color = r.color.empty() ? merged.color : r.color;
    merged.equivalent_link_id = r.equivalent_link_id;
    merged.content = r.content;
    merged.status = r.status;
    return persistence_.updateRequirement(merged);
}

bool RequirementService::deleteRequirementTree(const std::string &id)
{
    auto reqOpt = persistence_.getRequirementById(id);
    if (!reqOpt)
        return false;

    std::string versionId = reqOpt->version_id;
    std::string parentId = reqOpt->parent_id;
    auto allInVer = persistence_.getRequirementsByVersion(versionId);

    // Collect all descendants in BFS/DFS order
    std::set<std::string> toDelete;
    std::vector<std::string> queue{id};
    toDelete.insert(id);

    while (!queue.empty())
    {
        std::string cur = queue.back();
        queue.pop_back();
        for (const auto &r : allInVer)
        {
            if (r.parent_id == cur && !toDelete.count(r.id))
            {
                toDelete.insert(r.id);
                queue.push_back(r.id);
            }
        }
    }

    for (const auto &delId : toDelete)
    {
        persistence_.deleteRequirement(delId);
    }

    normalizeSiblingOrders(versionId, parentId);
    return true;
}

bool RequirementService::rearrangeRequirement(const std::string &id, const std::string &direction)
{
    auto reqOpt = persistence_.getRequirementById(id);
    if (!reqOpt)
        return false;

    std::string versionId = reqOpt->version_id;
    std::string parentId = reqOpt->parent_id;

    normalizeSiblingOrders(versionId, parentId);
    auto allInVer = persistence_.getRequirementsByVersion(versionId);
    std::vector<Requirement> siblings;
    for (const auto &r : allInVer)
    {
        if (r.parent_id == parentId)
            siblings.push_back(r);
    }
    std::sort(siblings.begin(), siblings.end(), [](const Requirement &a, const Requirement &b) {
        return a.order < b.order;
    });

    int idx = -1;
    for (size_t i = 0; i < siblings.size(); ++i)
    {
        if (siblings[i].id == id)
        {
            idx = static_cast<int>(i);
            break;
        }
    }
    if (idx < 0)
        return false;

    int swapIdx = (direction == "up") ? (idx - 1) : (idx + 1);
    if (swapIdx < 0 || swapIdx >= static_cast<int>(siblings.size()))
        return false;

    std::swap(siblings[idx].order, siblings[swapIdx].order);
    persistence_.updateRequirement(siblings[idx]);
    persistence_.updateRequirement(siblings[swapIdx]);
    normalizeSiblingOrders(versionId, parentId);
    return true;
}

bool RequirementService::indentRequirement(const std::string &id)
{
    auto reqOpt = persistence_.getRequirementById(id);
    if (!reqOpt)
        return false;

    std::string versionId = reqOpt->version_id;
    std::string oldParentId = reqOpt->parent_id;
    normalizeSiblingOrders(versionId, oldParentId);

    auto allInVer = persistence_.getRequirementsByVersion(versionId);
    std::vector<Requirement> siblings;
    for (const auto &r : allInVer)
    {
        if (r.parent_id == oldParentId)
            siblings.push_back(r);
    }
    std::sort(siblings.begin(), siblings.end(), [](const Requirement &a, const Requirement &b) {
        return a.order < b.order;
    });

    int idx = -1;
    for (size_t i = 0; i < siblings.size(); ++i)
    {
        if (siblings[i].id == id)
        {
            idx = static_cast<int>(i);
            break;
        }
    }
    // Must have a previous sibling to indent under
    if (idx <= 0)
        return false;

    std::string newParentId = siblings[idx - 1].id;
    int newOrder = 0;
    for (const auto &r : allInVer)
    {
        if (r.parent_id == newParentId)
            newOrder = (std::max)(newOrder, r.order + 1);
    }

    Requirement target = siblings[idx];
    target.parent_id = newParentId;
    target.order = newOrder;
    persistence_.updateRequirement(target);

    normalizeSiblingOrders(versionId, oldParentId);
    normalizeSiblingOrders(versionId, newParentId);
    return true;
}

bool RequirementService::outdentRequirement(const std::string &id)
{
    auto reqOpt = persistence_.getRequirementById(id);
    if (!reqOpt || reqOpt->parent_id.empty())
        return false;

    auto parentOpt = persistence_.getRequirementById(reqOpt->parent_id);
    if (!parentOpt)
        return false;

    std::string versionId = reqOpt->version_id;
    std::string oldParentId = reqOpt->parent_id;
    std::string grandParentId = parentOpt->parent_id;

    normalizeSiblingOrders(versionId, grandParentId);
    auto allInVer = persistence_.getRequirementsByVersion(versionId);

    // Re-fetch parent to get normalized order
    parentOpt = persistence_.getRequirementById(oldParentId);
    int insertOrder = parentOpt ? (parentOpt->order + 1) : 0;

    // Shift grandParent's children after parentOpt down by 1
    for (auto &r : allInVer)
    {
        if (r.parent_id == grandParentId && r.order >= insertOrder)
        {
            r.order += 1;
            persistence_.updateRequirement(r);
        }
    }

    Requirement target = *reqOpt;
    target.parent_id = grandParentId;
    target.order = insertOrder;
    persistence_.updateRequirement(target);

    normalizeSiblingOrders(versionId, oldParentId);
    normalizeSiblingOrders(versionId, grandParentId);
    return true;
}

bool RequirementService::isDescendantOf(const std::string &candidateId, const std::string &ancestorId, const std::vector<Requirement> &allInVersion)
{
    if (candidateId.empty() || ancestorId.empty())
        return false;
    if (candidateId == ancestorId)
        return true;

    std::map<std::string, std::string> parentMap;
    for (const auto &r : allInVersion)
        parentMap[r.id] = r.parent_id;

    std::string cur = candidateId;
    int guard = 0;
    while (!cur.empty() && guard++ < 1000)
    {
        if (cur == ancestorId)
            return true;
        auto it = parentMap.find(cur);
        if (it == parentMap.end())
            break;
        cur = it->second;
    }
    return false;
}

bool RequirementService::changeRequirementParent(const std::string &id, const std::string &newParentId)
{
    auto reqOpt = persistence_.getRequirementById(id);
    if (!reqOpt)
        return false;

    std::string versionId = reqOpt->version_id;
    std::string oldParentId = reqOpt->parent_id;
    if (oldParentId == newParentId)
        return true;

    auto allInVer = persistence_.getRequirementsByVersion(versionId);
    if (!newParentId.empty() && isDescendantOf(newParentId, id, allInVer))
        return false; // Cannot reparent into itself or its own descendant

    int nextOrder = 0;
    for (const auto &r : allInVer)
    {
        if (r.parent_id == newParentId)
            nextOrder = (std::max)(nextOrder, r.order + 1);
    }

    Requirement target = *reqOpt;
    target.parent_id = newParentId;
    target.order = nextOrder;
    persistence_.updateRequirement(target);

    normalizeSiblingOrders(versionId, oldParentId);
    normalizeSiblingOrders(versionId, newParentId);
    return true;
}

std::string RequirementService::pasteRequirement(const std::string &sourceReqId, const std::string &mode,
                                                 const std::string &targetProductId, const std::string &targetVersionId,
                                                 const std::string &targetParentId)
{
    auto srcOpt = persistence_.getRequirementById(sourceReqId);
    if (!srcOpt)
        return {};

    // If cutting and pasting within the same version, move the requirement directly
    if (mode == "cut" && srcOpt->version_id == targetVersionId)
    {
        if (changeRequirementParent(sourceReqId, targetParentId))
        {
            setFocusedRequirement(targetProductId, sourceReqId);
            return sourceReqId;
        }
        return {};
    }

    auto targetReqs = persistence_.getRequirementsByVersion(targetVersionId);
    if (srcOpt->version_id == targetVersionId && !targetParentId.empty() && isDescendantOf(targetParentId, sourceReqId, targetReqs))
    {
        // Prevent pasting a parent into its own descendant when cutting
        if (mode == "cut")
            return {};
    }

    int nextOrder = 0;
    for (const auto &r : targetReqs)
    {
        if (r.parent_id == targetParentId)
            nextOrder = (std::max)(nextOrder, r.order + 1);
    }

    auto srcVersionReqs = persistence_.getRequirementsByVersion(srcOpt->version_id);
    bool crossProduct = (srcOpt->product_id != targetProductId);
    std::string newId = cloneSubtreeInternal(*srcOpt, targetProductId, targetVersionId, targetParentId, nextOrder, srcVersionReqs, crossProduct);
    normalizeSiblingOrders(targetVersionId, targetParentId);

    if (mode == "cut")
    {
        deleteRequirementTree(sourceReqId);
    }

    setFocusedRequirement(targetProductId, newId);
    return newId;
}
