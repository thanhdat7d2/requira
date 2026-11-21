#pragma once
#include <string>
#include <vector>
#include "PersistenceService.h"

class RequirementService
{
public:
    RequirementService() = default;

    bool initialize(const std::wstring &workspaceDir);
    std::wstring getProjectStateAsJson(const std::wstring &extraAction = L"projectState",
                                       const std::string &statusMessage = "");

    const std::wstring &getCurrentProjectFile() const { return currentProjectFile_; }
    void setCurrentProjectFile(const std::wstring &path) { currentProjectFile_ = path; }

    bool newProject(const std::string &projectName, const std::string &author);
    void flushForSave() { persistence_.flushForArchive(); }
    bool saveProject(const std::wstring &filePath);
    bool loadProject(const std::wstring &filePath);

    // Metadata
    bool updateMetadata(const std::string &projectName, const std::string &author, const std::string &createdDatetime);

    // Equivalent Links
    std::string upsertEquivalentLink(const std::string &id, const std::string &conceptName);
    bool deleteEquivalentLink(const std::string &id);

    // Products
    std::string addProduct(const std::string &productName, const std::string &productIcon, const std::string &copyFromProductId);
    bool updateProduct(const std::string &id, const std::string &productName, const std::string &productIcon, const std::string &focusedReqId);
    bool deleteProduct(const std::string &id);
    bool reorderProducts(const std::vector<std::string> &orderedIds);
    bool setFocusedRequirement(const std::string &productId, const std::string &reqId);

    // Versions
    std::string addVersion(const std::string &productId, const std::string &versionNumber,
                           const std::string &versionName, const std::string &versionDescription,
                           const std::string &versionIcon, const std::string &releaseDate);
    bool updateVersion(const std::string &id, const std::string &versionNumber,
                       const std::string &versionName, const std::string &versionDescription,
                       const std::string &versionIcon, const std::string &releaseDate);
    bool deleteVersion(const std::string &id);

    // Requirements
    std::string addRequirement(const std::string &productId, const std::string &versionId,
                               const std::string &parentId, const std::string &title, const std::string &color,
                               const std::string &afterReqId = "");
    std::string addRequirementByCloning(const std::string &sourceReqId, const std::string &targetProductId,
                                        const std::string &targetVersionId, const std::string &targetParentId,
                                        const std::string &conceptName);
    bool updateRequirementFull(const Requirement &r);
    bool deleteRequirementTree(const std::string &id);
    bool rearrangeRequirement(const std::string &id, const std::string &direction);
    bool indentRequirement(const std::string &id);
    bool outdentRequirement(const std::string &id);
    bool changeRequirementParent(const std::string &id, const std::string &newParentId);
    std::string pasteRequirement(const std::string &sourceReqId, const std::string &mode,
                                 const std::string &targetProductId, const std::string &targetVersionId,
                                 const std::string &targetParentId);

    // Media & Icons
    std::string saveBase64Media(const std::string &versionId, const std::string &reqId,
                                const std::string &filename, const std::string &base64Data)
    {
        return persistence_.saveBase64Media(versionId, reqId, filename, base64Data);
    }
    std::string copyExternalMedia(const std::string &versionId, const std::string &reqId,
                                  const std::wstring &sourceFilePath)
    {
        return persistence_.copyExternalMedia(versionId, reqId, sourceFilePath);
    }
    std::string saveBase64Icon(const std::string &filename, const std::string &base64Data)
    {
        return persistence_.saveBase64Icon(filename, base64Data);
    }
    std::string copyExternalIcon(const std::wstring &sourceFilePath)
    {
        return persistence_.copyExternalIcon(sourceFilePath);
    }
    std::wstring getWorkspaceDir() const { return persistence_.getWorkspaceDir(); }

private:
    void normalizeSiblingOrders(const std::string &versionId, const std::string &parentId);
    bool isDescendantOf(const std::string &candidateId, const std::string &ancestorId, const std::vector<Requirement> &allInVersion);
    std::string cloneSubtreeInternal(const Requirement &srcRoot, const std::string &targetProductId,
                                     const std::string &targetVersionId, const std::string &targetParentId,
                                     int targetOrder, const std::vector<Requirement> &srcVersionReqs,
                                     bool preserveOrCreateEquivalentLinks);

    PersistenceService persistence_;
    std::wstring currentProjectFile_;
};
